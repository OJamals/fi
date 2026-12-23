// Recognize only the requested rectangle. Pixels remain local to the capture helper.
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Text.Json;
using DeepSeek.Cua.Protocol;
using global::Windows.Graphics.Imaging;
using global::Windows.Media.Ocr;

namespace DeepSeek.Cua.Windows;

internal sealed record RegionOcr(int X, int Y, int Width, int Height, int MaxLines)
{
    internal static RegionOcr? Parse(JsonElement parameters)
    {
        if (!parameters.TryGetProperty("ocr", out var region)) return null;
        int Read(string field) => checked((int)region.GetProperty(field).GetDouble());
        var result = new RegionOcr(Read("x"), Read("y"), Read("width"), Read("height"), Read("maxLines"));
        if (result.X + result.Width > 1000 || result.Y + result.Height > 1000)
            throw new NativeFailure("INVALID_ARGUMENT", "The region must lie inside the window");
        return result;
    }

    internal sealed record Reading(List<object> Lines, bool Truncated);

    internal async Task<Reading> Recognize(SoftwareBitmap bitmap, RequestContext context)
    {
        // The capture frame is BGRA8. Round inwards before copying the selected rows into the OCR image.
        int left = (bitmap.PixelWidth * X + 999) / 1000, top = (bitmap.PixelHeight * Y + 999) / 1000;
        int width = bitmap.PixelWidth * (X + Width) / 1000 - left;
        int height = bitmap.PixelHeight * (Y + Height) / 1000 - top;
        if (width < 1 || height < 1)
            throw new NativeFailure("INVALID_ARGUMENT", "The region must contain at least one full pixel");
        if (bitmap.BitmapPixelFormat != BitmapPixelFormat.Bgra8)
            throw new NativeFailure("OCR_UNAVAILABLE", "The capture format is unavailable for local text recognition");
        context.Check();
        OcrResult result;
        try
        {
            if (width > OcrEngine.MaxImageDimension || height > OcrEngine.MaxImageDimension)
                throw new NativeFailure("INVALID_ARGUMENT", "Choose a smaller region for local text recognition");
            var engine = OcrEngine.TryCreateFromUserProfileLanguages()
                ?? throw new NativeFailure("OCR_UNAVAILABLE", "Windows has no supported OCR language for this user");
            using var crop = Crop(bitmap, left, top, width, height);
            context.Check();
            result = await engine.RecognizeAsync(crop);
        }
        catch (COMException)
        {
            throw new NativeFailure("OCR_UNAVAILABLE", "Windows could not recognize text in the selected region");
        }
        context.Check();
        var lines = new List<object>();
        bool truncated = false;
        foreach (var line in result.Lines)
        {
            if (line.Words.Count == 0 || string.IsNullOrEmpty(line.Text)) continue;
            if (lines.Count == MaxLines) { truncated = true; break; }
            var boxes = line.Words.Select(word => word.BoundingRect).ToArray();
            int x1 = Math.Max(X, (int)Math.Floor((left + boxes.Min(b => b.Left)) * 1000 / bitmap.PixelWidth));
            int y1 = Math.Max(Y, (int)Math.Floor((top + boxes.Min(b => b.Top)) * 1000 / bitmap.PixelHeight));
            int x2 = Math.Min(X + Width, (int)Math.Ceiling((left + boxes.Max(b => b.Right)) * 1000 / bitmap.PixelWidth));
            int y2 = Math.Min(Y + Height, (int)Math.Ceiling((top + boxes.Max(b => b.Bottom)) * 1000 / bitmap.PixelHeight));
            if (x1 >= x2 || y1 >= y2) continue;
            string text = line.Text;
            if (text.Length > 512)
            {
                truncated = true;
                text = text.Substring(0, char.IsHighSurrogate(text[511]) ? 511 : 512);
            }
            // Windows OCR exposes word positions without a confidence score.
            lines.Add(new { text, confidence = (double?)null, x = x1, y = y1, width = x2 - x1, height = y2 - y1 });
        }
        return new Reading(lines, truncated);
    }

    private static SoftwareBitmap Crop(SoftwareBitmap bitmap, int left, int top, int width, int height)
    {
        var source = new byte[checked(bitmap.PixelWidth * bitmap.PixelHeight * 4)];
        var region = new byte[checked(width * height * 4)];
        try
        {
            bitmap.CopyToBuffer(source.AsBuffer());
            for (int y = 0; y < height; ++y)
                Buffer.BlockCopy(source, ((top + y) * bitmap.PixelWidth + left) * 4, region, y * width * 4, width * 4);
            return SoftwareBitmap.CreateCopyFromBuffer(region.AsBuffer(), BitmapPixelFormat.Bgra8, width, height, bitmap.BitmapAlphaMode);
        }
        finally
        {
            Array.Clear(source, 0, source.Length);
            Array.Clear(region, 0, region.Length);
        }
    }
}

// On-device Vision recognition, confined to the selected crop.
import CoreGraphics
import Foundation
import Vision

struct RegionOCR: Sendable {
    let x: Int
    let y: Int
    let width: Int
    let height: Int
    let maxLines: Int

    init(_ value: JSONValue) throws {
        let invalid = RequestParameters.invalid("Expected a window region in integer thousandths and a line limit from 1 to 100")
        guard let fields = value.object, Set(fields.keys) == ["x", "y", "width", "height", "maxLines"] else { throw invalid }
        func integer(_ key: String, _ range: ClosedRange<Int>) throws -> Int {
            guard let number = fields[key]?.number, let result = Int(exactly: number), range.contains(result) else { throw invalid }
            return result
        }
        x = try integer("x", 0...999)
        y = try integer("y", 0...999)
        width = try integer("width", 1...1000)
        height = try integer("height", 1...1000)
        maxLines = try integer("maxLines", 1...100)
        guard x + width <= 1000, y + height <= 1000 else { throw invalid }
    }

    static func coversPreferredLanguages(_ preferred: [String], supported: [String]) -> Bool {
        let languages = Set(supported.compactMap { Locale(identifier: $0).language.languageCode })
        return preferred.allSatisfy {
            guard let language = Locale(identifier: $0).language.languageCode else { return false }
            return languages.contains(language)
        }
    }

    func recognize(_ image: CGImage) throws -> [String: JSONValue] {
        // Round the crop inwards so recognition never includes neighboring pixels.
        let left = (image.width * x + 999) / 1000
        let top = (image.height * y + 999) / 1000
        let right = image.width * (x + width) / 1000
        let bottom = image.height * (y + height) / 1000
        guard right > left, bottom > top,
              let crop = image.cropping(to: CGRect(x: left, y: top, width: right - left, height: bottom - top)) else {
            throw RequestParameters.invalid("The region must contain at least one full pixel")
        }
        let request = VNRecognizeTextRequest()
        // The fast recognizer starts quickly, but supports fewer languages than the accurate model.
        request.recognitionLevel = .fast
        let fast = (try? request.supportedRecognitionLanguages()) ?? []
        if !Self.coversPreferredLanguages(Locale.preferredLanguages, supported: fast) {
            request.recognitionLevel = .accurate
        }
        request.usesLanguageCorrection = false
        request.automaticallyDetectsLanguage = true
        do { try VNImageRequestHandler(cgImage: crop, options: [:]).perform([request]) }
        catch { throw NativeFailure(code: "OCR_UNAVAILABLE", message: "Local text recognition failed for this region") }
        var lines = [JSONValue]()
        var truncated = false
        for observation in request.results ?? [] {
            guard let candidate = observation.topCandidates(1).first, !candidate.string.isEmpty else { continue }
            if lines.count == maxLines { truncated = true; break }
            let box = observation.boundingBox
            // Vision uses a bottom-left origin within the crop. The host uses window-relative top-left coordinates.
            let x1 = max(x, Int(floor((Double(left) + box.minX * Double(crop.width)) * 1000 / Double(image.width))))
            let x2 = min(x + width, Int(ceil((Double(left) + box.maxX * Double(crop.width)) * 1000 / Double(image.width))))
            let y1 = max(y, Int(floor((Double(top) + (1 - box.maxY) * Double(crop.height)) * 1000 / Double(image.height))))
            let y2 = min(y + height, Int(ceil((Double(top) + (1 - box.minY) * Double(crop.height)) * 1000 / Double(image.height))))
            guard x2 > x1, y2 > y1 else { continue }
            var text = candidate.string
            if text.utf16.count > 512 {
                truncated = true
                text = String(decoding: text.utf16.prefix(512), as: UTF16.self)
            }
            lines.append(.object(["text": .string(text), "confidence": .number(Double(candidate.confidence)),
                                  "x": .number(Double(x1)), "y": .number(Double(y1)),
                                  "width": .number(Double(x2 - x1)), "height": .number(Double(y2 - y1))]))
        }
        return ["coordinateSpace": .string("window-thousandths"), "lines": .array(lines), "truncated": .bool(truncated)]
    }
}

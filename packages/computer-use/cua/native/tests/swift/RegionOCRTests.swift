// Synthetic pixels exercise local recognition without observing the user's desktop.
import CoreGraphics
import CoreText
import Foundation
import Testing
@testable import CuaNative

private func crop(_ fields: [String: JSONValue] = [:]) -> JSONValue {
    let valid: [String: JSONValue] = ["x": .number(100), "y": .number(100), "width": .number(700),
                                      "height": .number(400), "maxLines": .number(2)]
    return .object(valid.merging(fields) { _, value in value })
}

@Test func regionOCRRejectsInvalidBoxesAndLimits() throws {
    for invalid in [crop(["width": .number(0)]), crop(["x": .number(301)]), crop(["y": .number(-1)]),
                    crop(["height": .number(901)]), crop(["x": .number(0.5)]), crop(["maxLines": .number(101)]),
                    crop(["maxLines": .number(0)]), crop(["unknown": .number(1)]), JSONValue.null] {
        #expect(throws: NativeFailure.self) { try RegionOCR(invalid) }
    }
    let raw = try JSONEncoder().encode(crop())
    let request = try NativeRequest(data: Data("""
        {"id":"abc","method":"screenshot","params":{"appHandle":"app","windowId":"1","ocr":\(String(decoding: raw, as: UTF8.self))}}
        """.utf8))
    let parameters = try RequestParameters(request)
    #expect(try RegionOCR(#require(parameters.values["ocr"])).width == 700)
}

@Test func regionOCRChecksAllPreferredLanguagesBeforeUsingTheFastRecognizer() {
    #expect(RegionOCR.coversPreferredLanguages(["en-GB", "fr-CA"], supported: ["en-US", "fr-FR"]))
    #expect(!RegionOCR.coversPreferredLanguages(["en-US", "zh-Hans"], supported: ["en-US"]))
    #expect(!RegionOCR.coversPreferredLanguages(["en-US"], supported: []))
}

@Test func regionOCRRecognizesOnlyTheSelectedCrop() throws {
    let context = try #require(CGContext(data: nil, width: 1200, height: 800, bitsPerComponent: 8, bytesPerRow: 0,
                                        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.setFillColor(CGColor(gray: 1, alpha: 1))
    context.fill(CGRect(x: 0, y: 0, width: 1200, height: 800))
    let font = CTFontCreateWithName("Helvetica" as CFString, 52, nil)
    for (label, y) in [("Station Report", 560), ("Outside", 140)] {
        let line = NSAttributedString(string: label, attributes: [NSAttributedString.Key(kCTFontAttributeName as String): font])
        context.textPosition = CGPoint(x: 240, y: y)
        CTLineDraw(CTLineCreateWithAttributedString(line), context)
    }
    let image = try #require(context.makeImage())
    let result = try RegionOCR(crop()).recognize(image)
    guard case .array(let lines) = result["lines"] else { Issue.record("Missing recognized lines"); return }
    let text = lines.compactMap { $0["text"].string }.joined(separator: " ")
    #expect(text.lowercased().contains("station"))
    #expect(!text.lowercased().contains("outside"))
    let first = try #require(lines.first)
    #expect((try #require(first["confidence"].number)) > 0)
    #expect((160...250).contains(try #require(first["x"].number)))
    #expect((200...350).contains(try #require(first["y"].number)))
    #expect(result["truncated"] == .bool(false))

    let capped = try RegionOCR(crop(["height": .number(900), "maxLines": .number(1)])).recognize(image)
    guard case .array(let visible) = capped["lines"] else { Issue.record("Missing capped lines"); return }
    #expect(visible.count == 1)
    #expect(capped["truncated"] == .bool(true))
    #expect(throws: NativeFailure.self) {
        try RegionOCR(crop(["height": .number(1)])).recognize(image)
    }
}

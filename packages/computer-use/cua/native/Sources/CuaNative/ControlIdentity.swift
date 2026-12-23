// A retained object can acquire a new label when a list recycles its rows.
import ApplicationServices
import Foundation

struct ControlIdentity: Equatable {
    let role: String
    let title: String?
    let description: String?
    let identifier: String?

    init(_ node: AXTextNode) {
        role = node.role
        title = node.title
        description = node.description
        identifier = node.identifier
    }

    func validate(_ node: AXTextNode) throws {
        guard self == ControlIdentity(node) else { throw Self.stale }
    }

    static var stale: NativeFailure {
        NativeFailure(code: "STALE_SNAPSHOT", message: "Control or containing row changed. Read fresh state before acting.")
    }
}

struct ControlRow {
    let element: AXUIElement
    let identity: ControlIdentity
    let depth: Int
}

struct ObservedControl {
    let identity: ControlIdentity
    let row: ControlRow?
    let depth: Int
}

struct ControlQuery: Equatable {
    let name: String
    let role: String?

    func matches(_ node: AXTextNode) -> Bool {
        if let role, node.role != role { return false }
        let title = node.title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let label = title.isEmpty ? node.description ?? "" : title
        return label.lowercased().contains(name.lowercased())
    }
}

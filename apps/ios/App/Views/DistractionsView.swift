import FamilyControls
import ManagedSettings
import SwiftUI

/// "Pick distractions once": iOS hands Bud opaque tokens for the apps,
/// categories and sites chosen here. They stay on this iPhone; the server and
/// assistants see only the name, as `ios-selection:<name>`.
struct DistractionsView: View {
  @EnvironmentObject var engine: Engine
  @State private var editing: StoredSelection?
  @State private var creating = false

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 18) {
        Text("Distractions").font(Theme.heading(32))
        Text("Choose once what pulls you away on this iPhone. Your assistant can then block it by name; the apps themselves stay private to this iPhone.")
          .font(Theme.text(15)).foregroundStyle(Theme.muted)
        if !engine.authorized {
          Card {
            Text("iOS shows the app picker only after you allow Screen Time.").font(Theme.text(15))
            Button("Allow Screen Time") { Task { await engine.requestAuthorization() } }
              .buttonStyle(PrimaryButtonStyle())
          }
        }
        ForEach(engine.selections) { stored in
          Card {
            HStack(alignment: .firstTextBaseline) {
              Text(stored.name).font(Theme.heading(20, style: .title3))
              Spacer()
              Menu {
                Button("Change") { editing = stored }
                Button("Copy target name") { UIPasteboard.general.string = stored.targetString }
                Button("Remove", role: .destructive) { engine.removeSelection(stored.alias) }
              } label: {
                Image(systemName: "ellipsis.circle").foregroundStyle(Theme.muted)
              }
              .accessibilityLabel("Actions for \(stored.name)")
            }
            Text(stored.targetString).font(Theme.time(13)).foregroundStyle(Theme.muted).textSelection(.enabled)
            Text(stored.summary).font(Theme.text(14))
            TokenLabels(selection: stored.selection)
          }
        }
        Button(engine.selections.isEmpty ? "Choose distractions" : "Add another selection") { creating = true }
          .buttonStyle(PrimaryButtonStyle())
          .disabled(!engine.authorized)
        Text("Tell your assistant, for example: “Block ios-selection:distractions on my iPhone from 9 to 12.” Picking happens only here; iOS does not let Bud list your apps by itself.")
          .font(Theme.text(13)).foregroundStyle(Theme.faint)
      }
      .padding(20)
    }
    .background(Theme.paper.ignoresSafeArea())
    .sheet(isPresented: $creating) {
      SelectionEditor(name: "Distractions", selection: FamilyActivitySelection(), alias: nil)
    }
    .sheet(item: $editing) { stored in
      SelectionEditor(name: stored.name, selection: stored.selection, alias: stored.alias)
    }
  }
}

/// The first few chosen items, drawn by iOS from their tokens.
struct TokenLabels: View {
  var selection: FamilyActivitySelection
  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      ForEach(Array(selection.applicationTokens.prefix(4)), id: \.self) { Label($0).font(Theme.text(14)) }
      ForEach(Array(selection.categoryTokens.prefix(3)), id: \.self) { Label($0).font(Theme.text(14)) }
      ForEach(Array(selection.webDomainTokens.prefix(3)), id: \.self) { Label($0).font(Theme.text(14)) }
    }
  }
}

struct SelectionEditor: View {
  @EnvironmentObject var engine: Engine
  @Environment(\.dismiss) private var dismiss
  @State var name: String
  @State var selection: FamilyActivitySelection
  var alias: String?

  var body: some View {
    NavigationStack {
      VStack(spacing: 0) {
        TextField("Name", text: $name)
          .font(Theme.text(17))
          .padding(12)
          .background(Theme.sheet, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
          .padding(.horizontal, 16).padding(.vertical, 10)
        Text("Bud and your assistant see “\(Targets.alias(for: name))”, not the apps.")
          .font(Theme.text(13)).foregroundStyle(Theme.muted).padding(.horizontal, 16)
        FamilyActivityPicker(
          headerText: "What pulls you away on this iPhone?",
          footerText: "Categories include the apps and sites in them.", selection: $selection)
      }
      .background(Theme.paper.ignoresSafeArea())
      .navigationTitle(alias == nil ? "Choose distractions" : "Change selection")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          Button("Save") {
            engine.saveSelection(
              name: name.trimmingCharacters(in: .whitespaces).isEmpty ? "Distractions" : name,
              selection: selection, replacing: alias)
            dismiss()
          }
        }
      }
    }
  }
}

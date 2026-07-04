import {
  App,
  Editor,
  MarkdownView,
  Plugin,
  PluginSettingTab,
  Setting,
  EditorSuggest,
  EditorPosition,
  TFile,
  TFolder,
  EditorSuggestTriggerInfo,
  EditorSuggestContext,
  Modal,
  moment,
} from "obsidian";

// --- 1. Define the Data Structures ---

interface TextExpanderSnippet {
  keyword: string;
  replacement: string;
  scope: string;
}

interface GlobalVariable {
  name: string;
  value: string;
}

interface TextExpanderSettings {
  triggerPrefix: string;
  triggerAction: "enter" | "same" | "custom";
  customSuffix: string;
  dateKeyword: string;
  defaultDateFormat: string;
  dateLanguage: string;
  snippets: TextExpanderSnippet[];
  globalVariables: GlobalVariable[];
}

const DEFAULT_SETTINGS: TextExpanderSettings = {
  triggerPrefix: ":",
  triggerAction: "enter",
  customSuffix: ".",
  dateKeyword: "date",
  defaultDateFormat: "DD/MM/YYYY",
  dateLanguage: "en",
  snippets: [
    {
      keyword: "hello",
      replacement: "Hello [Client Name]! My name is [My Name].",
      scope: "",
    },
    {
      keyword: "followup",
      replacement:
        "I will follow up with you next week on [Date+7:DD/MM/YYYY - dddd].",
      scope: "",
    },
  ],
  globalVariables: [{ name: "My Name", value: "Alex" }],
};

// --- 2. Core Plugin Class ---

export default class TextExpanderPlugin extends Plugin {
  settings: TextExpanderSettings;

  async onload() {
    await this.loadSettings();

    this.addSettingTab(new TextExpanderSettingTab(this.app, this));
    this.registerEditorSuggest(new TextExpanderSuggest(this.app, this));

    this.registerEvent(
      this.app.workspace.on(
        "editor-change",
        this.handleEditorChange.bind(this),
      ),
    );
  }

  handleEditorChange(editor: Editor, view: MarkdownView) {
    if (this.settings.triggerAction === "enter") return;

    const cursor = editor.getCursor();
    const lineText = editor.getLine(cursor.line);
    const textBeforeCursor = lineText.substring(0, cursor.ch);

    const prefix = this.settings.triggerPrefix;
    const suffix =
      this.settings.triggerAction === "same"
        ? this.settings.triggerPrefix
        : this.settings.customSuffix;

    if (textBeforeCursor.endsWith(suffix)) {
      const dateKw = this.settings.dateKeyword;
      if (dateKw) {
        const datePrefix = prefix + dateKw;
        const suffixIndex = textBeforeCursor.length - suffix.length;
        const lastDatePrefixIndex = textBeforeCursor.lastIndexOf(datePrefix);

        if (lastDatePrefixIndex !== -1 && lastDatePrefixIndex <= suffixIndex) {
          const captured = textBeforeCursor.substring(
            lastDatePrefixIndex,
            textBeforeCursor.length,
          );
          if (!captured.includes(" ")) {
            const modifiers = textBeforeCursor.substring(
              lastDatePrefixIndex + datePrefix.length,
              suffixIndex,
            );
            const replacement = `[Date${modifiers}]`;

            const startPos = { line: cursor.line, ch: lastDatePrefixIndex };
            this.insertSnippet(
              editor,
              { keyword: dateKw, replacement, scope: "" },
              startPos,
              cursor,
            );
            return;
          }
        }
      }

      const activeFile = this.app.workspace.getActiveFile();
      const activePath = activeFile ? activeFile.path : "";

      for (const snippet of this.settings.snippets) {
        if (!snippet.keyword) continue;

        if (snippet.scope && !activePath.includes(snippet.scope)) continue;

        const fullTrigger = prefix + snippet.keyword + suffix;

        if (textBeforeCursor.endsWith(fullTrigger)) {
          const startPos = {
            line: cursor.line,
            ch: cursor.ch - fullTrigger.length,
          };

          this.insertSnippet(editor, snippet, startPos, cursor);
          break;
        }
      }
    }
  }

  processDates(text: string): string {
    const dateRegex = /\[date([+-]\d+)?(?::([^\]]+))?\]/gi;
    return text.replace(dateRegex, (match, math, format) => {
      const daysToAdd = math ? parseInt(math, 10) : 0;
      const formatString = format || this.settings.defaultDateFormat;

      return moment()
        .add(daysToAdd, "days")
        .locale(this.settings.dateLanguage)
        .format(formatString);
    });
  }

  insertSnippet(
    editor: Editor,
    snippet: TextExpanderSnippet,
    startPos: EditorPosition,
    endPos: EditorPosition,
  ) {
    let parsedReplacement = snippet.replacement;

    parsedReplacement = this.processDates(parsedReplacement);

    this.settings.globalVariables.forEach((globalVar) => {
      if (!globalVar.name) return;
      parsedReplacement = parsedReplacement
        .split(`[${globalVar.name}]`)
        .join(globalVar.value);
    });

    const variableRegex = /\[([^\]]+)\]/g;
    const matches = [...parsedReplacement.matchAll(variableRegex)];

    if (matches.length > 0) {
      const uniqueVars = [...new Set(matches.map((m) => m[1]))];

      new VariableInputModal(
        this.app,
        parsedReplacement,
        uniqueVars,
        (finalText) => {
          editor.replaceRange(finalText, startPos, endPos);

          const lines = finalText.split("\n");
          const newCursor = {
            line: startPos.line + lines.length - 1,
            ch:
              lines.length === 1
                ? startPos.ch + finalText.length
                : lines[lines.length - 1].length,
          };
          editor.setCursor(newCursor);
        },
      ).open();
    } else {
      editor.replaceRange(parsedReplacement, startPos, endPos);
    }
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }
}

// --- 3. The Interactive Fill-in-the-Blank Modal ---

class VariableInputModal extends Modal {
  snippetText: string;
  variables: string[];
  values: Record<string, string> = {};
  onSubmit: (finalText: string) => void;

  constructor(
    app: App,
    snippetText: string,
    variables: string[],
    onSubmit: (finalText: string) => void,
  ) {
    super(app);
    this.snippetText = snippetText;
    this.variables = variables;
    this.onSubmit = onSubmit;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.createEl("h2", { text: "Fill in the blanks" });

    this.variables.forEach((variable, index) => {
      new Setting(contentEl).setName(variable).addText((text) => {
        text.onChange((value) => {
          this.values[variable] = value;
        });

        text.inputEl.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            this.close();
            this.submit();
          }
        });

        if (index === 0) {
          setTimeout(() => text.inputEl.focus(), 50);
        }
      });
    });

    new Setting(contentEl).addButton((btn) =>
      btn
        .setButtonText("Insert")
        .setCta()
        .onClick(() => {
          this.close();
          this.submit();
        }),
    );
  }

  submit() {
    let finalText = this.snippetText;

    this.variables.forEach((variable) => {
      const userInput = this.values[variable] || `[${variable}]`;
      finalText = finalText.split(`[${variable}]`).join(userInput);
    });

    this.onSubmit(finalText);
  }

  onClose() {
    this.contentEl.empty();
  }
}

// --- 4. The Auto-Complete Suggestion Box ---

class TextExpanderSuggest extends EditorSuggest<TextExpanderSnippet> {
  plugin: TextExpanderPlugin;

  constructor(app: App, plugin: TextExpanderPlugin) {
    super(app);
    this.plugin = plugin;
  }

  onTrigger(
    cursor: EditorPosition,
    editor: Editor,
    file: TFile,
  ): EditorSuggestTriggerInfo | null {
    const line = editor.getLine(cursor.line);
    const textBeforeCursor = line.substring(0, cursor.ch);
    const prefix = this.plugin.settings.triggerPrefix;

    if (!prefix) return null;

    const prefixIndex = textBeforeCursor.lastIndexOf(prefix);

    if (prefixIndex !== -1) {
      const query = textBeforeCursor.substring(prefixIndex + prefix.length);
      if (!query.includes(" ")) {
        return {
          start: { line: cursor.line, ch: prefixIndex },
          end: cursor,
          query: query,
        };
      }
    }
    return null;
  }

  getSuggestions(context: EditorSuggestContext): TextExpanderSnippet[] {
    const query = context.query.toLowerCase();
    const activeFile = this.plugin.app.workspace.getActiveFile();
    const activePath = activeFile ? activeFile.path : "";

    const suggestions = this.plugin.settings.snippets.filter((snippet) => {
      if (snippet.scope && !activePath.includes(snippet.scope)) {
        return false;
      }
      return snippet.keyword.toLowerCase().startsWith(query);
    });

    const dateKw = this.plugin.settings.dateKeyword.toLowerCase();
    if (dateKw && query.startsWith(dateKw)) {
      const modifiers = query.substring(dateKw.length);

      suggestions.unshift({
        keyword: query,
        replacement: `[Date${modifiers}]`,
        scope: "",
      });
    }

    return suggestions;
  }

  renderSuggestion(snippet: TextExpanderSnippet, el: HTMLElement): void {
    el.addClass("text-expander-suggestion-item");
    el.createEl("span", {
      text: snippet.keyword,
      cls: "text-expander-keyword",
      attr: { style: "font-weight: bold; margin-right: 10px;" },
    });

    const previewText = this.plugin
      .processDates(snippet.replacement)
      .substring(0, 40);
    el.createEl("small", {
      text: previewText,
      cls: "text-expander-preview",
      attr: { style: "opacity: 0.6;" },
    });
  }

  selectSuggestion(
    snippet: TextExpanderSnippet,
    evt: MouseEvent | KeyboardEvent,
  ): void {
    if (this.context) {
      this.plugin.insertSnippet(
        this.context.editor,
        snippet,
        this.context.start,
        this.context.end,
      );
    }
  }
}

// --- 5. Settings Tab UI ---

class TextExpanderSettingTab extends PluginSettingTab {
  plugin: TextExpanderPlugin;

  constructor(app: App, plugin: TextExpanderPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl("h2", { text: "Text Expander Settings" });

    // --- Fetch all folders in the vault ---
    const allFolders = this.app.vault
      .getAllLoadedFiles()
      .filter((f) => f instanceof TFolder);

    // --- Global Trigger Settings ---
    containerEl.createEl("h3", { text: "Trigger Configuration" });

    new Setting(containerEl)
      .setName("Start Prefix")
      .setDesc(
        "Select a character that opens the auto-complete box (e.g., : or /)",
      )
      .addText((text) =>
        text
          .setPlaceholder(":")
          .setValue(this.plugin.settings.triggerPrefix)
          .onChange(async (value) => {
            this.plugin.settings.triggerPrefix = value;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Expansion Action")
      .setDesc(
        "How do you want to finalize the text expansion once the box is open?",
      )
      .addDropdown((dropdown) =>
        dropdown
          .addOption("enter", "Press Enter (Select from Box)")
          .addOption("same", "Finish with same character (e.g., :keyword:)")
          .addOption(
            "custom",
            "Finish with a custom character (e.g., :keyword.)",
          )
          .setValue(this.plugin.settings.triggerAction)
          .onChange(async (value: "enter" | "same" | "custom") => {
            this.plugin.settings.triggerAction = value;
            await this.plugin.saveSettings();
            this.display();
          }),
      );

    if (this.plugin.settings.triggerAction === "custom") {
      new Setting(containerEl)
        .setName("Custom Suffix Character")
        .addText((text) =>
          text
            .setPlaceholder(".")
            .setValue(this.plugin.settings.customSuffix)
            .onChange(async (value) => {
              this.plugin.settings.customSuffix = value;
              await this.plugin.saveSettings();
            }),
        );
    }

    // --- Date Settings ---
    containerEl.createEl("h3", {
      text: "Date & Time Options",
      attr: { style: "margin-top: 2em;" },
    });

    new Setting(containerEl)
      .setName("Direct Date Keyword")
      .setDesc("The word used to instantly summon dates.")
      .addText((text) =>
        text
          .setPlaceholder("date")
          .setValue(this.plugin.settings.dateKeyword)
          .onChange(async (value) => {
            this.plugin.settings.dateKeyword = value;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Default Date Format")
      .setDesc("Standard Moment.js formatting (e.g., DD/MM/YYYY).")
      .addText((text) =>
        text
          .setPlaceholder("DD/MM/YYYY")
          .setValue(this.plugin.settings.defaultDateFormat)
          .onChange(async (value) => {
            this.plugin.settings.defaultDateFormat = value;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl).setName("Date Language").addDropdown((dropdown) =>
      dropdown
        .addOption("en", "English")
        .addOption("pt-br", "Português")
        .setValue(this.plugin.settings.dateLanguage)
        .onChange(async (value) => {
          this.plugin.settings.dateLanguage = value;
          await this.plugin.saveSettings();
        }),
    );

    // --- Global Variables Management ---
    containerEl.createEl("h3", {
      text: "Global Variables",
      attr: { style: "margin-top: 2em;" },
    });

    this.plugin.settings.globalVariables.forEach((globalVar, index) => {
      new Setting(containerEl)
        .addText((text) =>
          text
            .setPlaceholder("Name (e.g., My Name)")
            .setValue(globalVar.name)
            .onChange(async (value) => {
              this.plugin.settings.globalVariables[index].name = value;
              await this.plugin.saveSettings();
            }),
        )
        .addText((text) =>
          text
            .setPlaceholder("Value")
            .setValue(globalVar.value)
            .onChange(async (value) => {
              this.plugin.settings.globalVariables[index].value = value;
              await this.plugin.saveSettings();
            }),
        )
        .addButton((btn) =>
          btn
            .setButtonText("Delete")
            .setWarning()
            .onClick(async () => {
              this.plugin.settings.globalVariables.splice(index, 1);
              await this.plugin.saveSettings();
              this.display();
            }),
        );
    });

    new Setting(containerEl).addButton((btn) =>
      btn.setButtonText("+ Add Global Variable").onClick(async () => {
        this.plugin.settings.globalVariables.push({ name: "", value: "" });
        await this.plugin.saveSettings();
        this.display();
      }),
    );

    // --- Snippets Management ---
    containerEl.createEl("h3", {
      text: "Snippets",
      attr: { style: "margin-top: 2em;" },
    });

    this.plugin.settings.snippets.forEach((snippet, index) => {
      const setting = new Setting(containerEl)
        .addText((text) =>
          text
            .setPlaceholder("Keyword")
            .setValue(snippet.keyword)
            .onChange(async (value) => {
              this.plugin.settings.snippets[index].keyword = value;
              await this.plugin.saveSettings();
            }),
        )
        .addTextArea((text) =>
          text
            .setPlaceholder("Output text")
            .setValue(snippet.replacement)
            .onChange(async (value) => {
              this.plugin.settings.snippets[index].replacement = value;
              await this.plugin.saveSettings();
            }),
        )
        .addDropdown((dropdown) => {
          // Add the default global option
          dropdown.addOption("", "Global (Everywhere)");

          // Populate dropdown with all vault folders
          allFolders.forEach((f) => {
            // Skip the root folder '/' as 'Global' already covers it
            if (f.path !== "/") {
              dropdown.addOption(f.path, f.path);
            }
          });

          dropdown.setValue(snippet.scope || "").onChange(async (value) => {
            this.plugin.settings.snippets[index].scope = value;
            await this.plugin.saveSettings();
          });
        })
        .addButton((btn) =>
          btn
            .setButtonText("Delete")
            .setWarning()
            .onClick(async () => {
              this.plugin.settings.snippets.splice(index, 1);
              await this.plugin.saveSettings();
              this.display();
            }),
        );

      const textArea = setting.controlEl.querySelector("textarea");
      if (textArea) {
        textArea.setAttribute("rows", "3");
        textArea.setAttribute("cols", "30");
      }
    });

    new Setting(containerEl).addButton((btn) =>
      btn
        .setButtonText("+ Add New Snippet")
        .setCta()
        .onClick(async () => {
          this.plugin.settings.snippets.push({
            keyword: "",
            replacement: "",
            scope: "",
          });
          await this.plugin.saveSettings();
          this.display();
        }),
    );
  }
}

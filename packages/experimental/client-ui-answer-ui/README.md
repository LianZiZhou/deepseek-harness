---
description: "Run the interface programs of interactive answers in a sandbox, draw them in Chat, and edit their settings."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-answer-ui

English | [中文](README.zh.md)

## Summary

This Client plugin turns a `ui` code fence of an answer, or the result of a `render_ui` call, into a working interface. Programs run in a QuickJS interpreter inside a Web Worker and return a description of components; the page draws that description with its own controls. The plugin also draws the settings of the [interactive answers bundle](../answer-ui-bundle/README.md).

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Interfaces appear while the answer arrives: each finished statement and component is drawn, and a control can be used before the rest is complete. A program with an error shows the parts that work and the reason for the others. **Show source** replaces an interface with its program.

An answer can hold several interfaces with text between them. They share their values, so a control in one also changes the others. A slider moves by one step with the buttons at its ends. When a chart offers it, a click or a drag on the chart picks a point, and a shape in a drawing can be dragged; both also work with the arrow keys.

A button in an interface can prepare a message. Its text and data go to the composer, where the user reads and sends them; nothing is sent automatically.

The bundle page selects who writes interfaces: **Automatic**, **Main agent**, or **Subagent**. **Save** applies all pending settings together.

**Let interfaces use DeepSeek Harness** is off by default, and a dialog states the risks before it is turned on. While the saved setting is on, a program can list sessions and plugins, a button can open a listed session, and `PluginCard` shows a plugin. The card's title, description, and status come from the Plugins page, not from the program. A package that the Plugins page does not list is marked **Unverified**; its button opens the install dialog with the name filled in, and the user checks and installs it there. When the setting is off, the interface says so.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

`src/client/runtime/split.ts` finds the finished statements of a partial program, `compile.ts` translates JSX, removes the imports and wrapper component that models tend to add, declares missing state, shows a list or condition written at the top level, and lets a failing statement leave the others intact. A second declaration of a name is reported and left out. A component that fails is drawn again after the last statement, because it can use a name declared below it. A declaration written between the tags of a card runs before the card. `guest.ts` runs inside QuickJS and provides `useState`, `useMemo`, the components, and `send`. The only host function is number and date formatting.

The `ui` fences of one Markdown text are the blocks of one program: Chat's fence slot passes `earlier`, the bodies before a fence, and `UiPrograms.open()` finds the program that holds them. A block that repeats an earlier declaration word for word uses the earlier value. A block that declares the same name differently runs in a scope of its own, so unrelated interfaces do not disturb each other.

Each program has 32 MB of memory, 100 ms per run, and 4,000 components. `UiPrograms` ends a Worker that does not answer within three seconds; the other programs it ran start again from their source, with their initial values, at their next use. The Worker is one file that contains the interpreter and the compiler; it starts with the first interface.

`turn-interfaces.ts` collects the interfaces that the successful `render_ui` calls of a turn recorded, in call order, and the end of the turn shows them below the answer. It reads `tool/result` for a native call and `tool/ptc-dispatch` for a call made by a `run_code` program.

`harness.ts` publishes the lists while the saved setting is on and withdraws them when it is turned off. `UiPrograms` sends a program only the lists it has read. Archived, blank, and subagent sessions are left out, and at most 200 sessions are sent.

`view/flow.ts` groups neighboring components by what the reader does with them. Inputs become setting rows with aligned labels, figures share one row, list items and plugins share a list, and buttons close the interface; one line separates the inputs from the results. Programs therefore need no layout, and the styles use the theme's tokens and the primitives that the settings pages use.

`runtime/` does not depend on the page. `view/props.ts` checks every property before a component is drawn, and no component accepts a URL, HTML, or styles. `view/Drawing.tsx` draws only the SVG shapes that it lists and accepts numbers, path data, theme tones, and plain colors. It scales the shapes to the card's width but keeps lines and text at their size in pixels.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

[QuickJS for JavaScript](https://github.com/justjake/quickjs-emscripten) · [Host service](../answer-ui/README.md)

-----

<a id="model-experience"></a>
## Model Experience

None, as the plugin draws programs in the browser. Text from an interface reaches the model only as a message that the user sends.

#### KV Cache effect

No effect.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- An interface with access to DeepSeek Harness can put session titles in a message it prepares. The composer shows them before the user sends the message.
- Control positions are kept while the page is open. After a reload an interface starts with its default values.
- Programs cannot set styles or show images and links, the charts are lines and bars, and drawings have no animation.
- Interfaces share values only within one text of the answer; a tool call between two texts separates them.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

`tests/runtime.client.spec.ts` runs programs in the interpreter, including partial text, repairs, and limits. `tests/view.client.spec.tsx` renders the components. `tests/mount.client.spec.ts` checks registration and disposal.

</details>

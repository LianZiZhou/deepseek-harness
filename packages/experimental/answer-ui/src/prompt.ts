/** Model-facing text: the `ui` format, when and how the main model shows an interface, and the writing subagent's instructions. */

const EXAMPLE = `const [requests, setRequests] = useState(40000)
<Slider label="Requests per month" min={1000} max={200000} step={1000} value={requests} onChange={setRequests} />
const [hitRate, setHitRate] = useState(60)
<Slider label="Cache hit rate" min={0} max={95} unit="%" value={hitRate} onChange={setHitRate} />

const cost = rate => requests * 0.012 * ((100 - rate) * 0.28 + rate * 0.028) / 100
const usd = n => '$' + Math.round(n).toLocaleString()
<Row>
  <Stat label="Monthly cost" value={usd(cost(hitRate))} />
  <Stat label="Saved by caching" value={usd(cost(0) - cost(hitRate))} delta={Math.round(100 - cost(hitRate) / cost(0) * 100) + '%'} tone="success" />
</Row>

const rows = [0, 20, 40, 60, 80, 95].map(r => ({ rate: r + '%', cost: Math.round(cost(r)) }))
<BarChart title="Cost by hit rate" data={rows} x="rate" y="cost" />`

const RULES = `- Write only JavaScript statements and JSX elements, at the top level, in reading order. No imports, no wrapper component, no HTML page.
- Put each \`useState\` directly above the control that uses it, then the computed values, then the results, so the interface works while you write.
- Declare every name before the element that uses it: state, setters, lists, helpers, computed results.
- For a conditional element write \`{condition && <Text>…</Text>}\` and for a list \`{items.map(…)}\`. An element inside an \`if\` or \`for\` statement is not shown.
- Every input needs \`value\` (or \`checked\`) and \`onChange\`; \`onChange\` receives the new value. Compute results from state with plain \`const\`.
- There is no network, timer, DOM, \`style\` or \`className\`. Components are already styled; set only the props you need.
- Keep every result finite at both ends of each input, such as a 0% rate.
- Use real data. Label assumed numbers as assumptions in the interface.
- Labels use the user's language.`

const COMPONENTS = `Components (\`?\` marks an optional prop; \`tone\` is \`muted\`, \`accent\`, \`success\`, \`warning\` or \`danger\`):
- Layout: \`<Card title?>\`, \`<Row>\`, \`<Column>\`, \`<Grid columns>\`, \`<Divider />\`, \`<Tabs value onChange options>\`
- Text: \`<Heading>\`, \`<Text tone?>\`, \`<Badge tone?>\`, \`<Callout title? tone?>\`, \`<Code>\`
- Input: \`<Slider label min max step? unit? value onChange />\`, \`<NumberInput label value onChange />\`, \`<TextInput label value onChange />\`, \`<Select label options value onChange />\`, \`<Switch label checked onChange />\`, \`<Button onClick>\`; \`options\` is a list of strings or \`{ label, value }\`
- Data: \`<Stat label value delta? tone? />\` where \`tone\` colors the short \`delta\`, \`<Progress label value max />\`, \`<Item title description? meta? onClick? />\` for one row of a list, \`<Table columns rows />\` where \`columns\` is a list of \`{ key, label }\`, \`<LineChart title data x y />\`, \`<BarChart title data x y />\` where \`x\` is a key and \`y\` is a key or a list of keys. To let the user pick a point by click or drag, give a chart \`value\` and \`onSelect\`, which receives the \`x\` value: with \`value={seats} onSelect={setSeats}\` the chart and a slider move each other.
- Diagram: \`<Drawing width height title?>\` holds SVG shapes in your own coordinates: \`line\` (\`arrow\` adds a head), \`circle\`, \`rect\`, \`ellipse\`, \`path\`, \`polyline\`, \`polygon\`, \`text\`, \`g\`. \`tone\`, \`fill\` and \`stroke\` take a tone or a color; prefer tones, which suit both themes. Line widths and text sizes are in pixels. A shape can have \`onClick\`, and \`onDrag\` receives its new position \`{ x, y }\`: \`<circle cx={p.x} cy={p.y} r={6} tone="accent" onDrag={setP} />\`

\`send(text, data)\` in an \`onClick\` puts that text and data in the user's message box, where the user can edit and send it. Offer it only for a step that can follow.`

/**
 * Additional lines while the user allows interfaces to read their sessions and plugins. The main model never receives the
 * lists themselves.
 */
export const HARNESS_ACCESS = `The user's own DeepSeek Harness is available to the program. Use it only when the user asks about their sessions or plugins:
- \`const sessions = useSessions()\`: newest first, each \`{ id, title, workspace, running, updatedAt }\`; \`updatedAt\` is in milliseconds.
- \`const plugins = usePlugins()\`: each \`{ name, title, description, version, installed, enabled, official }\`.
- \`openSession(id)\` opens that session; call it in the \`onClick\` of an \`<Item>\`.
- \`<PluginCard name reason? />\` shows one plugin with facts from DeepSeek Harness and a button that opens it in Plugins. \`name\` is its npm package name; \`reason\` is one sentence on why this user needs it. The user reviews and installs it there; a program cannot install.

Both lists are empty for a moment and then load, and you do not see their contents, so compute everything you show from them. Suggest a package only when you know that it exists.
To preview a plugin that does not exist yet, draw its interface and add a \`<Button>\` that calls \`send('Build this plugin', { … })\` with the design.`

const PURPOSE = `## Interactive answers

An answer can contain a small working interface. When the user asks for a calculator, converter, planner, dashboard, panel or other small tool, even one with several views, the interface in your answer is that tool. Make it at once. Do not load a skill about pages or tools for it, even when the skill says that it covers such requests; load one only when the user wants to keep the tool, open it again later, or add it to the app.`

const WHEN = 'when the user will change an input, compare options, read a trend, or see how something works by moving its parts: calculators, what-if questions, plan and product comparisons, diagrams of a principle, data you have already gathered. Do not use one for code changes, task progress, a short fact, a plain list, or source code the user wants to copy. Most answers need none.'

/** System-prompt section that lets the main model write interfaces in its answers. */
export const ANSWER_UI_SECTION = `${PURPOSE} Write the interface in a fenced block whose language is exactly \`ui\`; the user sees it appear, and can use it, while you are still writing.

Use a \`ui\` block ${WHEN}

A complete answer with a \`ui\` block:

At 40,000 requests a month, a 60% cache hit rate cuts the input bill by about half. Try your own numbers:

\`\`\`ui
${EXAMPLE}
\`\`\`

Rules:
- Begin with the answer in one or two sentences of prose. The block adds to the answer; some readers see only its source.
- Write one block, unless an explanation belongs between two parts of the interface. The blocks of an answer are one program: a later block uses the state and names of the earlier ones without declaring them again, and changes in one show in all.
- Keep explanations and code samples outside the block.
${RULES}

${COMPONENTS}`

/** Added to the section while the main model may also call `render_ui`. */
export const GENERATOR_CHOICE = `\`render_ui\` makes the same kind of interface in another way: a subagent writes the program, and the user sees it below your answer. Choose one way for each interface, never both. Neither needs a skill:
- Write the \`ui\` block yourself when the interface is small, such as a few inputs and their results. The user watches it appear in your answer.
- Call \`render_ui\` when the interface is large, such as several views, many inputs, or long data; when the user needs more than one interface; or when the user asks for a subagent. Several calculators or tools in one request are several calls in one message, not a page to plan. The program stays out of this conversation, so do not work it out first.`

/** System-prompt section while only subagents write interfaces. */
export const RENDER_UI_SECTION = `${PURPOSE} Call \`render_ui\` to show one: a subagent writes it, and the user sees it below your answer.

Use \`render_ui\` ${WHEN} Answer the question itself in one or two sentences of prose.`

/** Task text for the subagent, placed before what the main model asked for. */
export const WRITER_INSTRUCTIONS = `Write one small working interface as a program. The request at the end says what the user needs and gives the data. You have no tools, and the user sees the running program instead of your text, so reply with one fenced block whose language is exactly \`ui\` and nothing else.

A complete reply:

\`\`\`ui
${EXAMPLE}
\`\`\`

Rules:
${RULES}

${COMPONENTS}`

/** Model-facing name of the tool that has a subagent write an interface. */
export const RENDER_UI_TOOL = 'render_ui'

/** What the main model reads about {@link RENDER_UI_TOOL}. */
export const RENDER_UI_DESCRIPTION = 'Have a subagent write a small working interface and show it to the user below your answer: a calculator, planner, what-if comparison, chart, or filterable table. '
  + 'The subagent sees only `title`, `brief` and `data`, not this conversation, so gather the data first. Call it once for each interface; several calls in one message run at the same time.'

/** Added to the tool description while the user allows interfaces to read their sessions and plugins. */
export const RENDER_UI_HARNESS = 'The interface can also list the user\'s sessions and plugins, open a session, and show a plugin to review; say in `brief` which of these it needs.'

/** Model-facing text: the `ui` format, when the main model should use it, and the local model's instructions. */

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
- Every input needs \`value\` (or \`checked\`) and \`onChange\`; \`onChange\` receives the new value. Compute results from state with plain \`const\`.
- There is no network, timer, DOM, \`style\` or \`className\`. Components are already styled; set only the props you need.
- Keep every result finite at both ends of each input, such as a 0% rate.
- Use real data. Label assumed numbers as assumptions in the interface.
- Labels use the user's language.`

const COMPONENTS = `Components (\`?\` marks an optional prop; \`tone\` is \`muted\`, \`accent\`, \`success\`, \`warning\` or \`danger\`):
- Layout: \`<Card title?>\`, \`<Row>\`, \`<Column>\`, \`<Grid columns>\`, \`<Divider />\`, \`<Tabs value onChange options>\`
- Text: \`<Heading>\`, \`<Text tone?>\`, \`<Badge tone?>\`, \`<Callout title? tone?>\`, \`<Code>\`
- Input: \`<Slider label min max step? unit? value onChange />\`, \`<NumberInput label value onChange />\`, \`<TextInput label value onChange />\`, \`<Select label options value onChange />\`, \`<Switch label checked onChange />\`, \`<Button onClick>\`; \`options\` is a list of strings or \`{ label, value }\`
- Data: \`<Stat label value delta? tone? />\` where \`tone\` colors the short \`delta\`, \`<Progress label value max />\`, \`<Item title description? meta? onClick? />\` for one row of a list, \`<Table columns rows />\` where \`columns\` is a list of \`{ key, label }\`, \`<LineChart title data x y />\`, \`<BarChart title data x y />\` where \`x\` is a key and \`y\` is a key or a list of keys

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

/** System-prompt section that lets the main model write interfaces in its answers. */
export const ANSWER_UI_SECTION = `## Interactive answers

An answer can contain a small working interface. When the user asks for a calculator, converter, planner or other small tool, the \`ui\` block is that tool. Write it at once, even when a skill about pages or tools seems to match; load such a skill only when the user wants to keep the tool, open it again later, or add it to the app. Write it in a fenced block whose language is exactly \`ui\`; the user sees it appear, and can use it, while you are still writing.

Use a \`ui\` block when the user will change an input, compare options, or read a trend: calculators, what-if questions, plan and product comparisons, data you have already gathered. Do not use one for code changes, task progress, a short fact, a plain list, or source code the user wants to copy. Most answers need none.

A complete answer with a \`ui\` block:

At 40,000 requests a month, a 60% cache hit rate cuts the input bill by about half. Try your own numbers:

\`\`\`ui
${EXAMPLE}
\`\`\`

Rules:
- Begin with the answer in one or two sentences of prose. The block adds to the answer; some readers see only its source.
- Write at most one block per answer, and keep explanations and code samples outside it.
${RULES}

${COMPONENTS}`

/** Instructions for the local model, which returns one program and nothing else. */
export const LOCAL_MODEL_SYSTEM = `You write one small working interface as a program. The request says what the user needs and gives the data. Reply with the program only: no explanation, no code fence.

A complete program:

${EXAMPLE}

Rules:
${RULES}

${COMPONENTS}`

/** Model-facing name of the local generation tool. */
export const RENDER_UI_TOOL = 'render_ui'

/** What the main model reads about the local generation tool. */
export const RENDER_UI_DESCRIPTION = 'Show the user a small working interface below your answer: a calculator, a what-if comparison, a chart, or a filterable table. '
  + 'Use it when the user will change an input, compare options, or read a trend; most answers need none. '
  + 'A local model builds it from `brief` and `data` alone and can take a minute or more, so gather the data first and call it once.'

/** Added to the tool description while the user allows interfaces to read their sessions and plugins. */
export const RENDER_UI_HARNESS = 'The interface can also list the user\'s sessions and plugins, open a session, and show a plugin to review; say in `brief` which of these it needs.'

# Agent Note: Checkpoints that keep what a summary loses

Status: implemented

English | [中文](2026-12-24-checkpoints-keep-what-a-summary-loses.zh.md)

## Problem

A compaction replaced the answered history with a model-written summary and the newest messages. Everything else was out of the model's reach, although the Session log still held it. Three losses followed.

- A summary keeps the task state and drops details. In one published measurement, the context after a compaction held none of the commands and error lines, 4% of the numbers, 16% of the paths, and 38% of the decisions ([paper](https://arxiv.org/abs/2611.39334)); in another, one compaction dropped 37% of the scope exclusions that users had stated ([paper](https://arxiv.org/abs/2610.31778)). The next compaction summarized the summary, so what the user said was paraphrased again each time.
- The checkpoint did not say where the original was, and a cut tool result did not either. The model could only guess or repeat the work.
- The model-free reduction ran first. It cut results that the model had not read yet, the summary then read the cut text, and each cut invalidated the background summary and the provider's prefix cache. A session whose tool results had 8,000 characters sent 52 background summary requests and discarded 51.

A separate cut on the wire replaced old tool results after an idle period. It left no trace in the Session log, named no copy, and made the request after the pause more expensive: a prefix sent again after 85 idle minutes was still 99% cached.

## Decision

A checkpoint holds four things: the summary, what the user said, the newest messages, and the location of everything else.

- **User words come from the log.** The checkpoint repeats every message a person wrote, each answer to a question, and each plan decision word for word, an edited message with its newest text, reading through earlier checkpoints to the original events. Code selects them; the summarizer is not asked to preserve them.
- **The replaced messages are saved as one readable file** through the optional `ctx.spillStore`. The checkpoint names that file and those of earlier checkpoints, and ends by telling the model to search them first when it needs an exact detail. It lists only the newest files, and every file names the ones before it: a session at a small threshold compacts hundreds of times, and a complete list would crowd out the user's words. A cut tool result names its saved text in the same way. The shipped base keeps these files in the DSH home, beside the Sessions that name them.
- **Pruning and summarizing are alternatives.** Pruning runs alone when it frees enough by itself; otherwise the summary reads the untouched history. Before a summary is requested, pruning goes on into the newest results that the model has read, because the summary would replace them as well; where a kept tail would hold them, they stay whole. When results filled the window and left a checkpoint no room for the user's words, the next compaction is a summary, because pruning alone would leave those words out for good. Neither touches tool results the model has not read. Overflow recovery is the exception, because the provider has already rejected the request.
- **The history always has room below a threshold.** Results the model has not read can take most of a small threshold, and no compaction may remove them. Compaction therefore starts once the history has reached half of the threshold, when that is later than the threshold itself and the window allows it. A compaction that leaves an eighth of that room free made progress, however soon the next one follows, so it does not count toward the pause after repeated refills. For the same reason a checkpoint that would take more than half of that room repeats fewer messages. A larger share than an eighth would pause a size whose checkpoint repeats what the user said beside a long summary, and losing those words costs more than an earlier compaction. The provider's count of the last answered request scales the estimated price of each message, because otherwise the difference would count as something no compaction removes and would raise the start.
- **One background summary per rewrite of the surface.** Messages that arrive later stay behind the checkpoint as they are.
- **Nothing is removed from a request without a Session event.** The cut on the wire is deleted.

### Measurement

`deepseek-flash` without thinking answered 16 questions about each of six synthetic coding transcripts of about 400,000 characters. The questions needed an exact error, number, path, or corrected value, or had to respect a rule, a rejected approach, a failed command, or a warning that the question did not mention.

| What the model had | Correct of 96 |
|---|---|
| Whole history, two runs | 91%, 92% |
| Earlier checkpoint: summary of the cut history, newest messages | 66% |
| Summary of the uncut history, newest messages | 73% |
| The same, with the location of the record and a ranked search | 88% |
| The same, with the user's messages | 90% |
| The same, without the summary | 79% |
| All messages, old tool results replaced by their location | 66% |
| This checkpoint and record file with `grep` and `read`, a milder note before the summary | 83% |
| This checkpoint and record file with `grep` and `read`, the shipped note at the end | 97% |

With the milder note, 15 of the 16 misses came without a single search. The note therefore stands last and says that a missing detail is usually in the file. On four new transcripts, the shipped note answered 34 of 37 questions and the milder one 30 of the same 37.

## Alternatives considered

**A more detailed summary.** A stricter instruction and a larger output improve what a summary keeps, but the losses depend mainly on the summarizing model, and no instruction makes a missing detail recoverable. In the measurement, a directive that also demanded exact errors, numbers, rules, and rejected approaches answered 84% of the questions, against 90% without it, so the directive is unchanged.

**Keep the whole history in the window.** At DeepSeek prices this is often the cheapest choice, because cached input costs 2–3% of uncached input, and it stays the behavior until the threshold. It cannot replace compaction: the window ends, and recall of details inside a full window was lower (56%) than with a search over a stored copy (90%) in the one study that compared them ([paper](https://arxiv.org/abs/2611.39334)).

**Hold a small threshold strictly.** Cutting unread results keeps every request below the number the user chose, but the model then never sees the middle of what it just asked for. Summarizing at every step, or giving up the chosen size after a few attempts, costs more context than the excess of one step's results.

**Clear old tool results at every step.** This changes the request prefix each time, which costs more than it saves when cached input is cheap, and it removes results the model may still need. Clearing in rare batches roughly breaks even.

**A search tool over the Session log.** The experimental `context-mode` package provides one. A file that the existing read and search tools open needs no new tool definition in every request, and works with any backend whose locator the model can use.

**Store the copy in the Session log only.** The log already holds every event, but its format is not made for reading, belongs to the persistence layer, and may be compressed. A separate file costs disk space and can expire.

**Enforce rules outside the model.** A rule repeated in the checkpoint can still be ignored. A ban that must hold belongs in a permission rule or tool check; this change does not add one.

## Consequences

Each checkpoint costs up to 16,384 more tokens for user messages and about 150 for the note, and writes one file. A repeated request can be outdated; the note tells the model that later messages win and that finished requests are done. Finding a detail takes a tool call, and nothing forces the model to make it. An agent without a tool that opens files gains nothing from the copy and turns it off with `saveRecord: false`.

Saved copies contain the conversation in plain text. They are readable by the current user only and, in the shipped base, stay until the Session is purged, because an age limit would delete files that a checkpoint still names. The directory therefore grows with the number of compactions; `cleanupPeriodDays` restores an age limit. The Session log keeps the original in any case.

The measurement covers recall right after one compaction of a synthetic transcript, with one small model. It does not show that more tasks succeed, and the effect of the note after many later messages is unknown. The published studies did not test this combination either.

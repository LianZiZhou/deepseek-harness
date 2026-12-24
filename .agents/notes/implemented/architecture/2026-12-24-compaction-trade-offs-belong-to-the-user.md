# Agent Note: Compaction trade-offs belong to the user

Status: implemented

English | [中文](2026-12-24-compaction-trade-offs-belong-to-the-user.zh.md)

## Problem

When a conversation compacts, and what it keeps, has no answer that is right for everyone. An early compaction makes every later request cheaper and loses details; a late one keeps details, costs more, and leaves the model a longer context in which it finds less. The previous default hid this choice and served neither side: it started at 800,000 tokens in a window of a million, where each request is expensive, and at 6,464 tokens in a window of 80,000, where a summary replaced almost nothing and the next one followed at once. A user could type a size and saw nothing of its effect.

## Decision

- **The default takes the best value for money.** It starts at 80% of the window, no later than 256,000 tokens, and leaves room for the reply and for a complete summary request. In estimates of four coding workloads of 100 to 600 requests in a window of a million, going from 256,000 to between 125,000 and 155,000 saves another 25–40% where cached input costs a tenth of the input price, and 10–25% where it costs a fiftieth; it also compacts about twice as often. The default stays at 256,000, because each summary loses details that no price shows, and the page offers the smaller sizes with their price.
- **A default below 40,000 tokens does not exist.** Between the instructions, the tool definitions, and the checkpoint, such a size leaves no room for work. A model with a small window then compacts only on overflow or by command, and the settings page says so. A size that the user chose is honored from 10,000 tokens.
- **A limit of cost never refuses a model switch.** The 256,000 cap says what is cheap, not what fits. A switch is refused only when the destination cannot hold the history.
- **What cannot be settled for everyone is a setting with a picture.** The user's words, recent steps, shortening of old results, and the background summary each have an estimated effect beside every option. Three presets cover common wishes. The estimate runs in the client with the engine's own rules, because a setting whose effect appears only after days is a guess.
- **The user's own token counts give the advice.** A typical task says nothing about a person whose tool results are ten times larger. A Session projection keeps the counts of every request, and the Host repeats those requests with other sizes in the background. A score names the part with the most to gain: cache hits, the first request, growth, or the size.
- **Advice keeps a distance from the cheapest size.** Price alone always favors a small size with many summaries, and a price does not show what each of them loses. A size is offered only when at least 20 requests fit between two compactions, when it is no larger than the default, and when it saves at least 5%. Of the sizes within 5% of the cheapest, the largest wins.
- **Only numbers are kept.** The projection holds token counts, model ids, times, and compaction sizes. Nothing is sent, and a size changes only when the user presses the button and saves.

The idea of rating one's own requests and repeating them with other sizes comes from [magpie](https://github.com/yetone/magpie) (MIT). The score, its parts, and the calculation are this repository's own.

## Alternatives considered

**A default of 150,000 tokens.** It is cheaper in most estimates with a large window. It also takes details from users who never opened the settings page, and the model prices for which it pays off most are not those of the shipped provider.

**Change the size automatically from the user's figures.** The figures cannot show how a model's steps would have changed, and a size that moves by itself makes a compaction impossible to predict. The page shows the advice and leaves the step to the user.

**Compute the figures in the client.** The client would have to read every Session log. The Host already folds the logs once, and the projection cache keeps the counts across restarts.

**Read the published price list at run time.** The table would follow price changes, but every start would make a request to an outside service, and the measured accuracy in the table is on no price list. The table states the month in which it was checked.

## Consequences

- The estimate follows the engine's rules by hand. A change in `compaction-basic` to when a compaction starts, what it keeps, or what it prunes needs the same change in `compaction-insights`.
- The price table grows old; a wrong price moves the advice but never a stored size.
- Sessions from before the projection count only after the background read their logs, 20 for each calculation.

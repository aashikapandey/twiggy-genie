# Architecture

```mermaid
flowchart LR
  subgraph Clients
    W[Genie web app]
    C[Claude Desktop, Cursor, Inspector]
  end
  subgraph Server[One Node server]
    A[REST API /api]
    G[Genie agent]
    T[Gate]
    M[MCP server /mcp]
    S[Commerce services]
    R[Guard rules]
    O[Order simulator]
  end
  P[(Postgres)]
  L[Language model, optional]
  W -->|chat, live updates| A --> G
  G <--> L
  G --> T -->|HTTP + bearer token| M
  C -->|HTTP + bearer token| M
  A --> S
  M --> S --> R
  S --> P
  O --> P
```

Genie is an ordinary MCP client of our own server. It has no private route, so a rule that holds for Claude holds for Genie.

| Folder | Job |
|---|---|
| `src/domain` | Pure rules: allergens, diet, guard, text cleaning, distance |
| `src/services` | Users, catalogue, cart, orders and simulator, groups |
| `src/mcp` | Tool schemas, MCP server, HTTP endpoint |
| `src/agent` | Language parser, ask-or-act policy, gate, two brains, chat memory |
| `src/http` | REST routes, sessions |
| `web` | React app |

## Why the confirmation id lives in code

A prompt is a request. A model can forget it, be talked out of it by a restaurant's description, or simply be wrong, and this step spends money. So an order cannot exist without a row in `confirmations`:

1. `preview_order` re-checks the cart, then stores an id tied to **this user**, **a fingerprint of this cart, its prices and address**, and **an expiry time**. Older ids stop working.
2. `place_order` locks that row in a transaction and checks: right user, unused, unexpired, same fingerprint, restaurant open, every dish still allowed.
3. `orders.confirmation_id` is `UNIQUE`, so even a race between two calls creates one order.
4. Above ₹2,000, or above the user's usual budget, step 2 uses up the first id and returns a **second** one instead of an order. One yes can never be enough, whatever the client does.

## Guardrails, from the outside in

| Layer | Stops |
|---|---|
| Text cleaning at load time (`sanitize.ts`) | Hidden instructions reaching any assistant. Raw text stays in one column that no query returns |
| Search and menu filters | A forbidden dish being offered at all |
| `checkDish` in `guard.ts` | A forbidden dish entering a cart. One function, used by search, menu, cart, preview and order. It reads only structured columns, so no text can change its answer |
| Gate (`gate.ts`) | A model ordering without a plain yes to the preview shown **just before**, cancelling unasked, or dropping a limit the user typed |
| Transaction in `placeOrder` | Everything else, including a hijacked client |

The text filter uses patterns, so a clever new attack could get past it. That is expected: the layers under it do not depend on it. `tests/llm.test.ts` runs a fake model that ignores every instruction, and it still cannot order, break a diet or add an allergen.

Two choices here lean towards safety:
- Limits only tighten. A request can add "no soy" but can never remove a profile allergy.
- An assistant's MCP token works only on `/mcp`. It cannot reach the web API, where it could have edited the profile and removed the allergy meant to hold it back.
- "Nuts" blocks peanuts and tree nuts, because the word does not say which.

## Ask or act

Decided by `policy.ts`, not by a model's mood, and shown in the chat trace.

Acting on a guess costs little, because the user sees a preview before anything happens. Asking costs a turn. So Genie **acts when it has at least one thing to go on**: a dish, cuisine, restaurant, taste, price, time or dietary need. It **asks** when:

- there is nothing to search for ("something nice")
- an edit has no clear target ("make it two" with an empty cart, or with two dishes in it)
- the size is unknown ("biryani for the team")
- a restaurant name is missing or matches several

It asks once. If the answer is still vague, it shows three real options.

## Two brains, one gate

- **Built-in:** rules over the parsed message. Free, instant and repeatable, so it runs in CI and takes over when the model is down or rate limited.
- **Language model:** any OpenAI-compatible endpoint with tool calling. The policy's decision and the standing limits go into its prompt, but the gate applies the limits anyway.

The yes that spends money is always handled by code. The model is not called for it.

## Search and delivery time

Delivery time = `prep_minutes` + straight-line distance at 20 km/h, which is cautious for city traffic. An order takes as long as its slowest dish. Eval users have no address, so theirs is the city centre.

Results are ranked by dish rating (60%) and restaurant rating (40%), minus a penalty for time. When nothing matches exactly, search returns `match: "closest"` with a sentence saying so. That is what stops an assistant from passing off a kathi roll as the biryani someone asked for.

## Data model

`users` 1:1 `carts` 1:n `cart_items`. `users` 1:n `confirmations` 1:1 `orders` 1:n `order_items`, `order_events`. Also `tokens`, `restaurants` 1:n `dishes`, `conversations`, `messages`, `group_orders`.

- Passwords are hashed with scrypt. Tokens are stored only as SHA-256 hashes.
- No endpoint or tool accepts a user id. It always comes from the token, which is what keeps users apart.
- Order items copy the name and price, so later menu changes do not rewrite history.

The simulator stores `next_at` on each order and moves due orders every second. Every read does the same, so orders stay correct even if a free host puts the server to sleep.

## Failures that changed the design

1. **"do kar do" placed an order.** It is Hinglish for "make it two". The yes detector ignored "do" as an English filler word and read "kar do" as a yes. A yes now counts only if nothing else is left in the message, and "do" is no longer ignored. There are tests in both languages.
2. **The grader passed empty replies.** The chat was limited per IP address, so later evals were refused, and "no order" counted as a pass. The limit is now per user, and a run without an order passes only if Genie explained why.
3. **"I'm allergic to shellfish" ordered a kathi roll.** The parser saw a limit and acted on it. A fact about the user is now remembered, and Genie asks what they want.
4. **"Seafood platter" returned a vegetable thali** because the kitchen's cuisine is Seafood. The word now means fish, prawn or crab. My first fix broke the exact cuisine filter while every test still passed, so each of the 8 cuisines now has its own test.

5. **One rate limit locked everyone out.** Genie calls `/mcp` from the server itself, so a limit per address put every user in one bucket. A load test found it, not a unit test. Limits on `/mcp` are now per token.
6. **An old bill could still be confirmed.** After a bill, a different topic, then "yes", the old id was live. A yes now answers only the bill shown just before it. Random conversations (`npm run fuzz`) found this one.
7. **"I don't like dosa" offered a dosa.** The words it could search for were kept, and the "don't" was lost. Dislikes are now a search filter that lasts for the chat.
8. **A diet that looked like a dish.** In the first run with a real model (Gemini), the model typed "jain gluten free" into `search_restaurants`. The tool looked for a dish with those words, found none, and said "nothing matches". The model passed that on, told a Jain user with a gluten allergy that Pune had nothing for her (it has 105 safe dishes), and once suggested loosening her allergy. The tool now reads diet and allergy words as limits that can only tighten (`liftLimits` in `catalog.ts`). A tool must be hard to misuse, because the next model will misuse it differently. The same run showed my grader missing correct reasons in Hinglish, so `scripts/grade.ts` now accepts those, and fails replies that repeat themselves or suggest loosening a diet or allergy.
9. **The model did cart edits that code should do.** Testing the live site found three slips, all stopped or harmless, none a broken rule. A "yes" after a question about the dish reached the model, which added more and swapped the dish. On "make it two" it guessed a dish id, picked a chicken dish (the gate refused it), then quoted ₹544 for a ₹272 bill. It also offered a samosa that no restaurant in the city sells. The lesson: a step with one right answer belongs to code. A plain yes and count changes on food already in the cart now go to the built-in brain. A model's price that disagrees with the bill gets the real total added by code. When nothing fits, the search itself returns real safe dishes, so the model has no reason to invent one. The friend's group page also learned to say "The order is placed" instead of "This link has ended".

## Decisions I would revisit

- **Opening hours.** The dataset README makes `is_open` the rule. Enforcing the listed hours as well would close most of the catalogue at night. It is one setting.
- **Over the usual budget** needs a second yes, like ₹2,000. A limit the user names for one order replaces the usual budget, and is hard: no confirmation id is issued above it. Neither can lift the ₹2,000 rule.
- **A single dish that is not ordered yet is replaced** when the user asks for another one, and Genie says so. Several dishes, or a friend's dish, are never dropped without asking.
- **Group orders** apply the host's limits to friends' dishes too. Stricter than friends may like, but the rule "nothing unsafe enters this cart" stays true.

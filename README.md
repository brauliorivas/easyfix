# Easyfix

**A voice companion that helps you set up or repair things, and learns from everyone who did it before you.**

Say what you have. Easyfix talks you through it, hands-free. It asks to see each finished step, and when you're stuck, it circles the part in your photo. When you finish, you can share what you learned, and the next person starts from there.

| Say it | Follow along | Show it | Reuse it |
|:---:|:---:|:---:|:---:|
| <img src="docs/home.png" width="200" alt="Start page with a large microphone button and the question: What are we fixing?"> | <img src="docs/step.png" width="200" alt="Step 1 of 4, Open the cover, with the microphone listening"> | <img src="docs/circle.png" width="200" alt="A photo of a remote control with the battery cover circled"> | <img src="docs/library.png" width="200" alt="Library page with a search bar, filters and four guides"> |
| Tap once, then talk | Ask anything, skip or go back | It circles the part you need | Start from a guide others improved |

<sub>Screenshots use sample guides and a drawn remote.</sub>

## How it works

Every job runs in its own [Sprite](https://sprites.dev), a small Linux machine on Fly.io. Finished jobs become experts that others can **fork**. Click a box to open its code.

```mermaid
flowchart TB
  phone(["📱 Your phone"])
  subgraph sprites ["Fly.io Sprites"]
    main["<b>Main</b><br>front page and library"]
    machine["<b>Machine</b><br>your private copy of a job"]
    expert["<b>Expert</b><br>a finished guide to fork"]
  end
  subgraph connectors ["Fly.io connectors"]
    deepgram["<b>Deepgram</b><br>hears and speaks"]
    claude["<b>Claude</b><br>plans, answers, finds parts"]
    pinecone["<b>Pinecone</b><br>finds matching guides"]
    box["<b>Box</b><br>keeps shared files"]
  end
  phone -->|"1. what you have"| main
  main -->|"2a. new: create"| machine
  expert -->|"2b. known: fork"| machine
  phone <-->|"3. voice and photos"| machine
  machine -->|"4. share, if you agree"| main
  main -->|"5. build"| expert
  sprites --> connectors

  click main href "https://github.com/brauliorivas/easyfix/blob/main/src/server.mjs" "Open server.mjs" _blank
  click machine href "https://github.com/brauliorivas/easyfix/blob/main/src/flow.mjs" "Open flow.mjs" _blank
  click expert href "https://github.com/brauliorivas/easyfix/blob/main/src/sprites.mjs" "Open sprites.mjs" _blank
  click claude href "https://github.com/brauliorivas/easyfix/blob/main/src/brain.mjs" "Open brain.mjs" _blank
  click deepgram href "https://github.com/brauliorivas/easyfix/blob/main/src/gateway.mjs" "Open gateway.mjs" _blank
  click pinecone href "https://github.com/brauliorivas/easyfix/blob/main/src/library.mjs" "Open library.mjs" _blank
  click box href "https://github.com/brauliorivas/easyfix/blob/main/src/library.mjs" "Open library.mjs" _blank
```

| Tool | What it does here | Code |
|---|---|---|
| **Sprites** | Keep each job private. An expert's checkpoint is forked for the next person. | [sprites.mjs](src/sprites.mjs) |
| **Claude** | Looks up the manual, writes the steps, answers you and finds the part in a photo. | [brain.mjs](src/brain.mjs) |
| **Deepgram** | Turns your voice into text and every reply into speech. | [gateway.mjs](src/gateway.mjs) |
| **Pinecone** | Matches your item to an expert by meaning, and your question to earlier tips. | [library.mjs](src/library.mjs) |
| **Box** | Stores each shared guide, with the photos and manual you chose to include. | [library.mjs](src/library.mjs) |

<details>
<summary><b>Who decides the next step?</b></summary>

Claude suggests and plain code decides. [flow.mjs](src/flow.mjs) keeps the step order. A dangerous step needs a clear "yes", and words like "smoke" or "shock" stop the job, whatever the model says.
</details>

<details>
<summary><b>What is private?</b></summary>

Your conversation and photos stay on your job's Sprite, apart from what Claude, Deepgram and Pinecone process to answer you. An expert is built only from the steps, tips and photos you agreed to share, never from your private copy.
</details>

<details>
<summary><b>Where are the keys?</b></summary>

Claude, Deepgram, Pinecone and Box go through Fly.io connectors, so their keys are never on a Sprite. The main Sprite holds one secret, a Fly.io token, because connectors can't create Sprites. The other Sprites never get it.
</details>

<details>
<summary><b>How does hands-free voice work?</b></summary>

The page listens all the time and sends one short clip at each pause, because the Deepgram connector works over HTTP and not as a live stream. The first tap turns on the sound, since browsers block it until then.
</details>

## Run it

You need connectors for Claude, Deepgram, Box and Pinecone that allow Sprites whose names start with `easyfix`. Inside such a Sprite:

```bash
git clone https://github.com/brauliorivas/easyfix easyfix-src && easyfix-src/scripts/install.sh
```

This tests every connector and starts the app. Until you go live, only people signed in to your Fly.io organization can open it. The access code protects your credit.

To give each job its own Sprite, create a token at `https://fly.io/dashboard/<your org>/sprites/tokens`, then run this inside the main Sprite:

```bash
easyfix-src/scripts/go-live.sh
```

It asks for the token, makes the page public and shows your link and access code.

Everything it saves stays apart from your other data: one `easyfix` folder in Box and one `easyfix` index in Pinecone.

Settings are environment variables, listed in [.env.example](.env.example).

## Limits

- Circles can be wrong, so the words describe the part too.
- If no manual is found, the guide is general and the page says so.
- English only. No live video, accounts or public uploads.

## License

[Apache 2.0](LICENSE)

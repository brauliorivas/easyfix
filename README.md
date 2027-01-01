# Easyfix

A hands-free voice companion that helps you set up or repair something. Every finished job teaches the next person's.

1. Choose **Set up** or **Repair** on your phone and say what you have.
2. If someone has already done it, you get your own fork of that expert. If not, Easyfix reads the manual first.
3. It talks you through one step at a time. The microphone stays on, so your hands stay free.
4. If you're stuck, show it a photo and it circles the part.
5. When you finish, you choose whether to share the steps and lessons. That becomes an expert others can fork.

## How it's built

| Part | Job |
|---|---|
| Main Sprite | The front page and the library. Creates the other Sprites. |
| Machine Sprite | One person's private copy: progress, photos and conversation. |
| Expert Sprite | A finished guide with the lessons and marked photos people chose to share. Its checkpoint is what others fork. |
| Claude | Understands you, writes the guide, reads photos and finds the part. |
| Deepgram | Hears you and speaks. The connector is HTTP only, so the page sends one clip at each pause. |
| Box | Keeps each guide, plus the marked photos and manual you chose to share. |
| Pinecone | Matches what you have to an expert, and what you say to earlier lessons. |

All four services go through Fly.io connectors, so no provider key is on a Sprite.

**Claude suggests and code decides.** `src/flow.mjs` owns the step order. A risky step needs a clear "yes", a powered item starts disconnected, and words like "smoke" or "shock" stop the job, whatever the model says.

An expert is built from the shared guide alone, never from someone's private copy.

## Run it

You need connectors for Claude, Deepgram, Box and Pinecone that allow Sprites whose names start with `easyfix`. Inside such a Sprite:

```bash
git clone https://github.com/brauliorivas/fixit easyfix-src && easyfix-src/scripts/install.sh
```

This tests every connector and starts the app. Until you go live, only people signed in to your Fly.io organization can open it. The access code protects your credit.

To give each job its own Sprite, create a token at `https://fly.io/dashboard/<your org>/sprites/tokens`, then run this inside the main Sprite:

```bash
easyfix-src/scripts/go-live.sh
```

It asks for the token, makes the page public and shows your link and access code. Fly.io's connectors can't wrap its own Sprites API, so this is the one secret the main Sprite holds. The other Sprites never get it.

Everything it saves stays apart from your other data: one `easyfix` folder in Box and one `easyfix` index in Pinecone.

All settings are environment variables, listed in [.env.example](.env.example).

## Limits

- Circles can be wrong. Impossible ones are never drawn, and the words describe the part too.
- If no manual is found, the guide is general and the page says so.
- English only. No live video, accounts or public uploads.

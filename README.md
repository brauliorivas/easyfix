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
| Expert Sprite | A finished guide with nothing private in it. Its checkpoint is what others fork. |
| Claude | Understands you, writes the guide, reads photos and finds the part. |
| Deepgram | Hears you and speaks. The connector is HTTP only, so the page sends one clip at each pause. |
| Box | Keeps each guide, and the photos you picked. |
| Pinecone | Matches what you have to an expert, and what you say to earlier lessons. |

All four services go through Fly.io connectors, so no provider key is on a Sprite.

**Claude suggests and code decides.** `src/flow.mjs` owns the step order. A risky step needs a clear "yes", a powered item starts disconnected, and words like "smoke" or "shock" stop the job, whatever the model says.

An expert is built from the shared guide alone, never from someone's private copy.

## Run it

You need connectors for Claude, Deepgram, Box and Pinecone that allow Sprites whose names start with `easyfix`. Inside such a Sprite:

```bash
git clone https://github.com/brauliorivas/fixit easyfix-src && easyfix-src/scripts/install.sh
```

This starts the app, tests every connector and shows where your access code is. Then make the Sprite's URL public. The page needs HTTPS for the microphone, and the access code protects your credit.

To give each job its own Sprite, create a Sprites token limited to the name prefix `easyfix`, set it as `EASYFIX_SPRITES_TOKEN` in `~/easyfix/data/.env`, and run the install script again. Fly.io's connectors can't wrap its own Sprites API, so this is the one secret the main Sprite holds. The other Sprites never get it.

All settings are environment variables, listed in [.env.example](.env.example).

## Test

The project uses pnpm. `pnpm install && pnpm test` runs the whole flow against stand-in services, including the page in Chrome with a recording as the microphone.

## Limits

- Circles can be wrong. Impossible ones are never drawn, and the words describe the part too.
- If no manual is found, the guide is general and the page says so.
- English only. No live video, accounts or public uploads.

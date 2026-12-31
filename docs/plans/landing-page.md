# A public front page for Koala

**Where it stands, 2026-12-30** (main at `2444fcdc8`):

- **Not built:** a signed-out person at root still goes straight to sign-in. There is no page, no `robots.txt`, no sitemap and no way
  to ask for an invite.
- **Decided since this was written** (register, `marketing-landing-page` and `koala-is-for-friends-building-together`): a visitor
  can ask for an invite, and the owner chooses who gets one; the page speaks first to a group of technical friends building something
  together, with a section on building for a client; it says nothing of price or hosting; it is shown at the bare domain already owned
  and at root's address when signed out; it ships in the same pass as the redesign, with real screenshots. The redesign is merged, so
  this page is what is left of that pass. The same entry settles, to be overruled if wrong: no analytics, English first, plain tone.
- **Waiting on the owner:** the words and look of the page. The newest mockup is `docs/plans/landing-page/mockup-no-wrinkles.html`
  (`5fcd4edef`), a 1950s advertisement spoken by the koala. Question 5 below, whether every root shows this page, has no answer
  either.
- **No longer true below:** the tab is named Koala, not No Wrinkles (`d0ef56c7c`); the icon in `favicon.svg` is still Vite's; and the
  screens and addresses described under "What exists today" are those before the redesign.

The register's entry is `marketing-landing-page` in
`tests/alignment/decisions.ts`; the owner's words, 2026-12-28: "We should just do the full mock up refactor, I don't see a reason to delay, we also need a marketing landing page for users who are signed out and for seo and marketing reasons". What follows is the proposal
as it was made that day, at 28a29f256.

The mockup is `docs/plans/landing-page/mockup.html` (one file, no outside requests), with screenshots in
`docs/plans/landing-page/shots/` (`desktop-top.png`, `desktop-full.png`, `phone-top.png`, `phone-full.png`).

How this was made: reading `main` at 28a29f256; flow maps from `npm run flows` (sign-in, join-project, invite-collaborator,
add-machine); `npm run refs` on `joinLink` (5 references), `LandingRoute` (4) and `signInPlace` (18); `npm run said` for the
owner's words on landing pages, pricing, hosting and licence. Grep only for literals (robots, sitemap, Open Graph, the join
link's text).

## What exists today

### What a signed-out person sees

There is no public page anywhere. A signed-out browser is sent straight to sign-in, on root and on a person's own Koala alike.

- The same React app serves both (`apps/frontend`). Its router uses hash routes (`createHashHistory`,
  `apps/frontend/src/shell/router.tsx:409`), so every address is `/#/…` and the server sees only `/`.
- `/` and any unknown route render `LandingRoute` (`router.tsx:30-39`), which only redirects a signed-in person to `/chat` or
  `/projects` (`apps/frontend/src/shell/ShellRoutes.tsx:7-10`). The name is the only "landing" there is.
- `RootLayout` asks who is signed in; with nobody, it asks the server where to sign in (`signInPlace`,
  `apps/frontend/src/shell/RootLayout.tsx:109`) and sends the browser there at once (`RootLayout.tsx:120-123`). While that
  happens the person sees a spinner on a dark page (`RootLayout.tsx:298-304`).
- On root that place is `/api/auth/oidc/start` (`apps/backend/src/accounts/routes/auth.ts:209-212`,
  `apps/backend/src/instances/lib/oidc.ts:15`). Root is the OpenID provider and its own client: the provider sends the browser
  back to `<root>/?resume=/oidc/interaction/<id>` (`apps/backend/src/accounts/routes/interaction.ts:41-42`) and only then does
  the person see something, the sign-in form (`RootLayout.tsx:306-308`,
  `apps/frontend/src/features/accounts/components/Login.tsx`).
- On a person's own Koala the place is the same path on the instance (`apps/backend/src/instances/routes/sign-in.ts:85-88`),
  which redirects to root's provider (`sign-in.ts:28-36`), so the person ends at the same form on root.
- Someone following an invite link is the one exception: `/#/join?code=…` shows the invitation before sign-in
  (`RootLayout.tsx:294-296`). The link is made by `joinLink` (`apps/backend/src/accounts/lib/project-people.ts:161-162`), used
  by `People.ts:156`.
- Making an account needs an invite code, except the very first account of a root
  (`apps/backend/src/accounts/routes/auth.ts:76-95`; the form says "This platform is invite-only", `Login.tsx:381`). The
  register's `sign-up-at-root` says the same.

### How the page is served

- Vite builds one page, `apps/frontend/index.html`, into `apps/frontend/dist`. In production the backend itself serves that
  folder and answers every path outside `/api` with `index.html` (`apps/backend/src/index.ts:596-604`), for root and for an
  instance alike; there is no check of which it is.
- Root's Caddy only passes requests through: root's own address goes to the backend (`Caddyfile:40-51`), the mesh address to
  Headscale, and each person's addresses under the people's domain to their machine (`Caddyfile:76-84`).
- In dev two Vite servers serve the app (`scripts/dev.sh:73-74`) and pass `/api`, `/oidc`, `/socket.io` and `/machine.sh` to
  their backend (`apps/frontend/vite.config.ts:20-25`). The backend serves no page in dev.
- `index.html` has the title "No Wrinkles", no description, no Open Graph tags, no canonical address
  (`apps/frontend/index.html:12`). `apps/frontend/public/favicon.svg` is still Vite's own mark, not the koala. There is no
  `robots.txt`, no sitemap, no server-side rendering and no prerendering anywhere in the repository. Nothing tells a search
  engine to stay out of a person's own Koala either.
- The only pages the backend writes as HTML are the small sign-in notices
  (`apps/backend/src/platform/lib/sign-in-pages.ts:3-4`, `apps/backend/src/instances/services/RootProvider.ts:488`,
  `apps/backend/src/instances/lib/oidc.ts:550`).

### Which addresses exist

- Root: `app.<domain>` (`scripts/root-node/bootstrap.sh:5`), and `mesh.<domain>` for the mesh. The bare domain itself is served
  by nothing: the Caddyfile has no block for it and bootstrap checks no record for it.
- A person's Koala and their apps: names under the people's domain, which must be a different registered domain from root's
  (`bootstrap.sh:35-37`).
- A search engine or a new visitor can only reach root's address. A person's own Koala is theirs and their collaborators'.

### What root can truthfully offer a visitor

- Signing in, and making an account with an invite code. Open sign-up does not exist.
- Adding a machine with one command, once signed in.
- Nothing public beyond that: the release catalogue's routes are for instances, not people; there is no documentation site
  (`docs/` is for operators and developers); the command line tool is on branches (`plan/koala-cli`, `cli/1-*`), not on `main`;
  the pool trial is archived until a hosted version exists (register: `pool`).
- The repository has no licence file and no price anywhere; `package.json` is private.

## What the person sees, today and after

| Who | Today | After |
|---|---|---|
| Signed out, at root's address with nothing after it | a spinner, then root's sign-in form | the public page, with "Create your account" and "Sign in" |
| Signed out, pressing "Sign in" there | (no such button) | the same sign-in form as today, by the same path |
| Signed in, at root's address | sent on to their own Koala, or shown what is shared with them | the same; they never see the public page |
| Following an invite link | the invitation, then sign-in | the same; never the public page |
| Coming back from the sign-in provider (`?resume=…`), a password reset, a provider's answer | the sign-in form | the same |
| Signing out at root | sign-in form again | the public page |
| At a person's own Koala, signed out | straight to sign-in at root | the same; a person's Koala never shows the public page |
| A search engine at root | an empty page titled "No Wrinkles" | the page's text, a title and description, `robots.txt`, a sitemap |
| A search engine at a person's Koala | the same empty page, indexable | told to stay out |

## How to build it so search engines can read it

The three ways, compared honestly:

**(a) A static HTML file made at build time, served at `/`.** Vite can emit a second page. The content needs no JavaScript,
which is what search engines and slow phones want. But three things go wrong. The page's absolute addresses (canonical, Open
Graph, the sitemap) depend on the root's own domain, which is set when a root is installed, not when the image is built. Who
gets the page (signed out, no sign-in in progress) is a decision per request, and a file cannot make it, so the backend would
decide anyway. And in dev the backend serves no files, so the same decision would have to be written a second time in Vite.
Having Caddy serve the file adds a mount and a second server of the frontend for no gain.

**(b) Prerendering one route of the app.** The app uses hash routes, so the server has exactly one document for every route;
prerendering `/` means putting marketing into the page every signed-in person and every person's own Koala loads, then having
React replace it. The content would arrive with the whole app bundle behind it. Worst for speed, and the page would flash on
people it is not for.

**(c) The backend writes the page, as it does the sign-in notices.** One pure function returns the HTML from root's public
address; one route decides who gets it. It is the same in dev and production, knows the real domain, has no build step of its
own and is tested as text. The cost: the page is written as a string in TypeScript with hand-written CSS, outside Tailwind,
and its images are plain files.

**Recommended: (c).** One rule, in one place:

- On root, `GET /` with no session cookie and no query string answers the public page. Anything else at `/` (a session
  cookie, `?resume=…`, any query) is sent on to the app at `/app`, keeping the query; the browser keeps the `#/…` part itself.
- On a person's Koala, `GET /` always goes to the app at `/app`.
- `/app` needs nothing new: production already answers any path with the app (`index.ts:600`) and Vite does the same in dev.
  Every existing address (`/#/…`, `/?resume=…`) keeps working through that one hop.
- The invite link becomes `<root>/app#/join?code=…` (`joinLink`), so an invited person never touches `/`. For a `#/…` address
  typed or bookmarked at `/` by someone signed out, which no server can see, the page carries one inline line in its head that
  moves on to `/app` before anything is drawn. That line is the page's only script.
- Signing out at root ends on the public page.

What it touches (to be confirmed with `npm run flows` and `npm run refs` as the change list before code):

- new, backend: a pure `landing-page.ts` (the HTML), a pure `front-door.ts` (who gets what), `robots.ts` and the sitemap, and
  one small router for `/`, `/robots.txt` and `/sitemap.xml`, mounted for both roles before the static files; its place among
  the areas is settled with the change list (the sign-in notices live in `platform/lib`).
- `apps/backend/src/index.ts`: mount it; route order there is load-bearing.
- `apps/backend/src/accounts/lib/project-people.ts` (`joinLink`) and its test.
- `apps/frontend/vite.config.ts`: pass exactly `/`, `/robots.txt` and `/sitemap.xml` to the backend in dev.
- `apps/frontend/index.html`: title "Koala", and `noindex`, since the app is never something to find in a search.
- `apps/frontend/public/`: the koala as `favicon.svg`, and one share image for Open Graph.
- `apps/frontend/src/shell/RootLayout.tsx`: after signing out at root, go to `/` as a full page load.
- `tests/coupling/flows.json`: a flow for the front door, since nobody clicks to start it.
- Nothing in Caddy, unless the page should also answer at the bare domain (question 7).

What the page carries:

- `<title>` and a description written for people; one `h1`; landmarks, headings in order, a skip link, visible focus, text
  contrast of at least 4.5 to 1, nothing that moves.
- A canonical address, Open Graph and Twitter card tags with one image, and `SoftwareApplication` structured data stating only
  the name, what it is and the systems it supports. No price, rating or review fields.
- `robots.txt` on root allows `/` and disallows `/api/`, `/oidc/` and `/app`, and names the sitemap; the sitemap lists `/`.
  On a person's Koala `robots.txt` disallows everything. Apps keep their own.
- Speed: one HTML answer with its CSS inline, system fonts, inline SVG; no script the content waits for; images with their
  sizes set and loaded lazily below the first screen. The answer is sent with `Vary: Cookie` and revalidated, not stored.
- A content security policy that allows nothing from anywhere else, and the one inline line by its hash.
- No cookies, no trackers, no third-party fonts or scripts by default, by the owner's rule for product questions: "always side with the user and whatever decision makes it easier and less invasive to them".

## What the page says

Only statements that are true of `main` today. Where the mockup uses sample names, they are marked.

1. **Top**: the koala, "Koala", and "Sign in".
2. **Hero**: "Your own Koala, on your own machines." Koala deploys apps and model servers on computers you own, and runs
   agents that work on your projects there. One action, "Create your account", with "Sign in" beside it, and one plain line
   that accounts are by invite. A drawing, not a screenshot: root as a trunk, two machines as branches, apps as leaves.
3. **In one sentence**: Koala turns the computers you already have into one place to run your apps, your own AI models and the
   agents that build things for you, behind a single sign-in.
4. **What it does**, four things:
   - Deploys apps for you: Odoo, WordPress, Nextcloud, Audiobookshelf, Open WebUI and others.
   - Runs your own models: vLLM or TabbyAPI on a machine's GPUs, and chat with a model on your hardware.
   - Puts agents to work on your projects: they plan, build in a sandbox and are judged before it counts; the coding agents on
     your machine (Claude Code, Codex, Gemini, Antigravity, Goose) can join in.
   - Lets you bring people in: invite someone to a project by email, or share one app; they reach only what you shared.
5. **How it works**, three steps: add a machine with one command (it dials outward, so no port forwarding); sign in once (root
   holds your account and signs you in; your Koala runs on your machine, which starts when something runs and stops when
   idle); invite collaborators by email.
6. **A real screenshot**, shown in the mockup as a labelled empty frame.
7. **What you can run**: model servers, apps, coding agents, by name.
8. **What you need, and what Koala is not**: a computer of your own; Linux of the Fedora and RedHat families, Debian or
   Ubuntu; a GPU for model servers; an invite code. Not somewhere else's computers; not on when your machine is off; not open
   to everyone yet.
9. **Foot**: the two actions again, and that the page sets no cookies and loads nothing from anyone else.

Left out because nothing in the repository supports it: prices, a licence, customer numbers, quotes from users, benchmarks,
compliance claims, a hosted service, macOS or Windows, the command line tool, documentation links.

Planned, not on the page: everything in the redesign mockup (`docs/plans/frontend-structure/` on branch
`plan/frontend-structure`): the home page with "Ask Koala", project rooms and channels, design approval, the "Shared with you"
launcher, the phone layout, renting a server from the Machines page. If the page ships after the redesign, the screenshot and
some wording come from it then.

## Tests, and how it is proven live

Each new test is watched failing first.

- **Unit**: the front door's decision for every case in the table above (root or instance; cookie or none; query or none).
  The page's text: exactly one `h1`, title, description, canonical and Open Graph addresses built from root's address, valid
  structured data, no address outside root's own, no script but the one line and its hash matching the policy. `robots.txt`
  and the sitemap per role. `joinLink`'s new shape.
- **Component** (frontend): signing out at root leaves for `/`; `RootLayout`'s existing sign-in and join tests stay green
  unchanged.
- **Integration** (the real backend, both roles): `GET /` as nobody answers the page on root and the app on an instance;
  with a session cookie, with `?resume=…`, the app; `robots.txt` and the sitemap; the headers. The existing
  `frontend-routes.integration.test.ts` learns the three new routes.
- **A check on the words**: a test that every app, agent and system the page names is one the code knows (the app catalogue,
  the agent list, setup's supported systems), so the page cannot go on claiming something that was removed.
- **Live** (rule 3), in a browser against the running dev stack and added to a live suite: a fresh browser at
  `http://koala.localhost:5175` sees the page with no script running; "Sign in" ends at the sign-in form; signing in ends at
  the person's Koala; visiting root's address again while signed in never shows the page; a real invite link from a real
  invitation opens the invitation, not the page; signing out ends on the page; `http://dev.localhost:5173` signed out still
  goes straight to sign-in. Lighthouse run by hand for speed, accessibility and search, with its numbers reported. On a hosted
  root, the same walk and a look at what a search engine's fetch returns; that part cannot be proven on this computer.

## Open questions for the owner

Each with a recommendation, as put on 2026-12-28. The owner has since answered 1, 2, 3, 4, 7, 8 and 11 (register,
`marketing-landing-page`); 6, 9 and 10 were settled for them there, to be overruled if wrong; 5 is open, and of 12 the icon is left.

1. **Who is the page for?** Recommended: people who already run things on their own computers (a home server, a GPU box) and
   want apps, their own models and agents on them without wiring it together; second, someone building for a client, as in
   the Odoo example the collaborators plan started from. The mockup is written for the first.
2. **What is the one action?** Accounts need an invite today, so a button to create an account is honest only with a line
   beside it that accounts are by invite, as the mockup has it. The alternatives are a new thing to build: asking for an
   invite (a form, mail, a list of people asking), or opening sign-up. Recommended: keep that button with the invite line
   now, and decide on asking for an invite as its own feature.
3. **Is Koala offered as a hosted service, or only run by oneself?** The repository has one root that the owner hosts, people
   adding their own machines to it, and scripts to stand up a root of one's own; the pool trial is archived until a hosted version
   is out. Recommended: the page says what is true now (your account is at root, everything runs on your machines) and says
   nothing about hosting until that is decided.
4. **Price and licence.** Nothing in the repository: no licence file, no price. Recommended: say neither on the page until
   both are decided; a page that says "free" or "open source" would be a promise nobody has made.
5. **Should every root show this page, or only the owner's?** Anyone who stands up their own root would serve Koala's public
   page at their address. Recommended: a root setting, asked for at install with no default, so the owner's root shows it and
   another operator chooses.
6. **Tone.** Recommended: plain and specific, as the mockup: what it does, what you need, what it is not. No superlatives.
7. **The public address.** Root is `app.nowrinkles.dev`; the product is called Koala; the bare domain serves nothing.
   Recommended: the page answers at root's address first (what was asked for), and the bare domain shows the same page with
   one canonical address once the owner names which domain the public should know. That second step touches Caddy and root's
   DNS records.
8. **Real screenshots or drawings?** Recommended: one drawing in the hero that explains the layout, and real screenshots of
   the real app below, taken by a script from the running app so they cannot drift into fiction.
9. **Analytics.** Recommended: none. If numbers are wanted later, count requests from root's own Caddy log, with no cookie
   and nothing sent to anyone else, switched on by the owner.
10. **Languages.** Recommended: English only at first, built so the text is one table a second language can replace.
11. **Before the redesign or with it?** Recommended: build the page now with the drawing and without a screenshot, since it
    does not depend on the app's look, and add screenshots when the redesign lands, so the page never shows an app that is
    about to change.
12. **The name in the browser tab and the icon.** `index.html` says "No Wrinkles" and the icon is Vite's. Recommended: both
    become Koala's as part of this work.

## Could not be determined

- Whether search engines should find root at all before sign-up is open; a page that asks for an invite code may be better
  found later. That is the owner's call under question 2.
- How the page behaves behind the hosted root's real Caddy and certificate; only a hosted run shows it.
- Whether the join command's exact text may be shown publicly; the mockup shows a labelled stand-in instead.

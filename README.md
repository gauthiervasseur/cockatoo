# Cockatoo

An 80s-style board for classes and hackathons. The teacher pastes prompts, code, data and results; students read them and copy them with one click instead of typing along.

**Students:** https://gauthiervasseur.github.io/cockatoo/

## Post types

| Type   | Color  | Use it for                         |
|--------|--------|------------------------------------|
| PROMPT | pink   | prompts to paste into an AI tool   |
| CODE   | cyan   | code (syntax highlighted)          |
| DATA   | amber  | CSV, JSON, sample rows             |
| RESULT | green  | expected output, answers           |
| NOTE   | violet | instructions, links, Wi-Fi, breaks |

Students can hide types and resize the text (A− / A+). A post that arrives while their tab is in the background shows up as `(1) Cockatoo` in the tab title.

## Teacher setup (once per browser)

1. Create a fine-grained token at https://github.com/settings/personal-access-tokens/new
   - Repository access: **Only select repositories → cockatoo**
   - Permissions → Repository → **Contents: Read and write**
2. Open the site, click **teacher** in the footer (or go to `…/cockatoo/#teach`), and paste the token.
   It is kept in that browser's localStorage only.

Then pick a type, paste, and press **SEND** (or ⌘/Ctrl + Enter). **✕** deletes a post. Two buttons start a fresh session (each asks for a second click):

- **CLEAR BOARD** empties the board. Past posts stay in the git history of `posts.json`.
- **WIPE HISTORY** empties the board *and* rewrites the repository history so that no commit ever contained a post. Code commits are kept, with the same message, author and date. Every commit made from the page is dropped.

After a wipe the commit ids change: in a local clone, run `git fetch && git reset --hard origin/main` before working on the code. GitHub can still serve a dropped commit to someone who already has its exact URL until it garbage-collects it, and anyone who cloned or forked the repo keeps their copy.

## How it works

- Every post is a commit to [`posts.json`](posts.json), made through the GitHub API with the teacher's token. These commits start with `[board]`, which is how WIPE HISTORY tells them from code commits.
- Students' pages check `posts.json` on GitHub Pages every 15 seconds. Pages takes about a minute to publish a change.
- So that students don't have to wait for that, new posts are also pushed instantly through [ntfy.sh](https://ntfy.sh) (free, no account), on the topic set in [`config.js`](config.js). Anyone who knows the topic could push to it, so a pushed post that never reaches `posts.json` disappears after 6 minutes. Set `ntfyTopic: ''` to turn this off.
- No build step: plain HTML, CSS and JavaScript. When you change a file, bump the `?v=` number on the files in `index.html` and the version in the footer, so browsers don't keep running the old version from cache.

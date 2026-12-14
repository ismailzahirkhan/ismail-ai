# Ismail – your own AI assistant

A ChatGPT/Claude-style assistant with your own name, running on your own server, powered by Claude.

**What it can do**
- Chat about anything: answer questions, explain, write, translate (English, Urdu, Roman Urdu…), brainstorm, plan, do maths, write and debug code
- **Search the web** for news, prices and current facts, and show its sources
- **Read files**: images (photos, screenshots), PDFs, and text/code files (txt, csv, json, py, js…). Attach, drag and drop, or paste an image
- Model picker: **Fast / Smart / Best**
- Several conversations in a sidebar, replies streamed word by word, Copy and Regenerate buttons, works on phones, light and dark mode
- **Access code** so only people you choose can use it (and spend your money)

```
ismail/
├── server.js          ← the server (keeps your API key secret, talks to Claude)
├── instructions.md    ← Ismail's personality and rules  ✏️ edit if you like
├── public/index.html  ← the chat page (welcome text + suggestions at the top of the <script>)
├── .env.example       ← settings template → copy to .env  ✏️ required
└── package.json
```

## 1. Get an API key
1. Go to https://console.anthropic.com and create an account.
2. Add credits under **Billing**, and set a **monthly spend limit** so you're never surprised.
3. Under **API Keys**, create a key (starts with `sk-ant-`). Keep it secret.

## 2. Try it on your computer
Needs Node.js 18 or newer (https://nodejs.org).

```bash
cd ismail
npm install
cp .env.example .env        # Windows: copy .env.example .env
# open .env: paste your API key and choose an ACCESS_CODE
npm start
```
Open http://localhost:3000, enter your access code, and chat.

## 3. Put it on your server (Ubuntu VPS)

```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs nginx

# upload the ismail folder (scp / FileZilla), then:
cd ismail
npm install --omit=dev
cp .env.example .env && nano .env

sudo npm install -g pm2
pm2 start server.js --name ismail
pm2 save && pm2 startup
```

### Your domain + HTTPS with Nginx
Point a DNS **A record** (e.g. `ai.yourdomain.com`) at your server's IP, then create `/etc/nginx/sites-available/ismail`:

```nginx
server {
    server_name ai.yourdomain.com;
    client_max_body_size 60m;          # allows file uploads

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;           # replies appear word by word
        proxy_read_timeout 300s;       # long answers / web searches
    }
}
```

```bash
sudo ln -s /etc/nginx/sites-available/ismail /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d ai.yourdomain.com
```

**cPanel hosting?** Use **Setup Node.js App**: app root = this folder, startup file = `server.js`, add the `.env` values as environment variables, click **Run NPM Install**, then **Start**.

## Settings (.env)
| Setting | What it does |
|---|---|
| `BOT_NAME` | The assistant's name everywhere |
| `ACCESS_CODE` | Code people must enter. Leave empty to open it to everyone (you pay for all use) |
| `ENABLED_MODELS` | Which of `fast,smart,best` appear in the picker |
| `DEFAULT_MODEL` | Picked by default |
| `WEB_SEARCH` | `on` / `off` |
| `MAX_SEARCHES_PER_REPLY` | Caps searches (each one costs extra) |
| `MAX_TOKENS` | Longest reply |
| `RATE_LIMIT_PER_HOUR` | Messages per visitor per hour |

After changing `.env` or `instructions.md`, run `pm2 restart ismail`.

## Costs
You pay Anthropic per message, based on the length of the conversation, the files sent and the model. Roughly: **Fast** is cheapest, **Smart** costs several times more, **Best** costs the most. Web searches are charged on top. Long chats and big PDFs cost more, because the whole conversation (including files) is sent with each new message. Starting a new chat keeps things cheap. See current prices at https://www.anthropic.com/pricing.

## What it can't do (compared to Claude's own app)
It can't run code, create downloadable files (Word, Excel, slides), generate images, or connect to apps like Gmail. It also doesn't remember past chats across devices: chats are saved in each visitor's browser, and attached files are forgotten after a page reload. These can be added later, but each one is a bigger project.

## Safety
- Your API key lives only in `.env` on the server. Never put it in `index.html` or upload `.env` to GitHub (`.gitignore` already excludes it).
- Keep `ACCESS_CODE` set unless you're happy paying for strangers' use.
- The server doesn't store conversations.

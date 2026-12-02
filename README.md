# Yeri Web

Self-hosted na dashboard para i-manage ang Discord server gamit ang sarili mong bot. Walang demo account: ilalagay mo ang bot token, at gagana na ang kick, ban, timeout, messages, webhooks at slash commands.

Walang dependencies. Kailangan lang ng **Node.js 22 o mas bago**.

## Mabilis na simula

1. I-extract ang folder, buksan ang terminal doon.
2. Kopyahin ang `.env.example` papuntang `.env` at palitan ang `ADMIN_PASSWORD` (ito ang password para makapasok sa dashboard).
3. Patakbuhin:
   ```
   node server.js
   ```
4. Buksan ang http://localhost:3000, mag-sign in, tapos i-paste ang bot token.

## Paggawa ng bot (isang beses lang)

1. Pumunta sa https://discord.com/developers/applications at pindutin ang **New Application**.
2. Buksan ang **Bot** tab:
   - Pindutin ang **Reset Token** at kopyahin ito. Ito ang ilalagay sa dashboard.
   - I-on ang **Server Members Intent** at i-save. Kung hindi ito naka-on, hindi makakalista ng members ang Discord.
3. Pagkakonekta ng bot sa dashboard, pindutin ang **+** sa kaliwang gilid. Ito ang invite link na may tamang permissions.
4. **Mahalaga:** sa Discord, **Server settings → Roles**, ilagay ang role ng bot **sa itaas** ng mga role na gusto mong ma-kick, ban o timeout. Hindi pwedeng i-moderate ng bot ang may mas mataas o parehong role, at hindi rin ang server owner. Ipinapakita ito ng dashboard bago ka pa pumindot.

## Mga feature

| Tab | Ginagawa |
| --- | --- |
| Members | Hanapin ang member, tapos timeout, kick o ban na may reason (lalabas sa audit log). |
| Bans | Ban gamit ang User ID (kahit wala sa server), listahan ng banned, unban. |
| Messages | Basahin ang channel, magpadala bilang bot, burahin ang huling 1 hanggang 100 mensahe. |
| Webhooks | Magpadala gamit ang kahit anong webhook URL, gumawa o magbura ng webhook ng server. |
| Slash commands | `/kick`, `/ban`, `/unban`, `/timeout`, `/purge`. Para lang sa may tamang permission. |
| Activity | Live na log ng joins, leaves, bans at paggamit ng commands. |

Para gumana ang slash commands: pindutin ang **Add commands to this server** sa Slash commands tab. Kailangang nakabukas ang `node server.js` para sumagot ang bot.

## Seguridad (basahin ito)

Kaya ng dashboard na ito mag-ban at mag-kick, kaya protektado ito:

- Sa sarili mong computer, naka-bind sa `127.0.0.1`. Kapag may `PORT` mula sa host (Railway, Render, VPS), nakikinig ito sa `0.0.0.0` para maabot ng deploy. Puwede mo ring i-set ang `HOST` nang direkta.
- May password (`ADMIN_PASSWORD`). Kung wala kang nilagay, gagawa ng random at ipi-print sa terminal.
- Ang bot token ay nasa memory lang ng server. Hindi ito ipinapadala pabalik sa browser at hindi sinusulat sa file. Kung gusto mong awtomatiko itong kumonekta, ilagay ang `DISCORD_TOKEN` sa `.env`.
- Kung ilalagay mo sa VPS, i-set ang `HOST=0.0.0.0` **at maglagay ng HTTPS** (Caddy o nginx sa harap). Huwag i-expose nang walang HTTPS.
- Huwag i-share ang bot token kahit kanino. Kapag nakita ito ng iba, i-Reset Token agad.

## Kung may problema

- **"Discord won't list members"**: i-on ang Server Members Intent, tapos i-disconnect at i-connect ulit ang bot.
- **"Discord refused" sa kick/ban**: nasa ilalim ng target ang role ng bot, o kulang ang permission. Tingnan ang hakbang 4 sa itaas.
- **Hindi sumasagot ang slash command**: tingnan kung "Bot online" ang pill sa itaas, at kung naka-add ang commands sa server.
- **Hindi lumalabas ang joins/leaves sa Activity**: kailangan din ng Server Members Intent para dito.

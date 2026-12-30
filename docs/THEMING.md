# Theming the Discord roster overlay

`overlay/discord-roster.html` is styled entirely by CSS custom properties in one
`:root {}` block plus a handful of URL params — the same re-skin model as the
other components in this family.

![row layout](roster-row.png)

## Preserving a theme during upgrades

Keep the source and your overrides separately. Before replacing an old
installation, save the changed `:root` properties from `discord-roster.html`
and `nameplate.html`, plus the OBS source URLs and Custom CSS. Compare the
property names with the new version. Reapply the changed properties through
URL settings or OBS Custom CSS and check the result in a spare scene. Copying
old HTML over a new viewer can undo fixes to role selection.

A [staged release](RELEASE.md) checks every served byte. Keep the files in
the bundle unchanged. The direct edits below are for a working copy.
Review and test a custom build separately if the supplied settings cannot
express your theme.

## The 60-second reskin

Open `discord-roster.html`, edit the `:root` block:

| Variable | Default | What it drives |
|---|---|---|
| `--gap` | `14px` | spacing between members |
| `--name-size` / `--name-color` / `--name-font` | `13px` / near-white / Segoe UI | name labels |
| `--chip-bg` | dark translucent | per-member backing chip |
| `--chip-pad` | `8px` | chip padding |
| `--badge-bg` / `--badge-fg` | dark disc / red | mute+deaf badge disc and glyph |
| `--blink-s` | `.9s` | speaking pulse period |
| `--radius` | `14px` | chip corner radius |

The glow colour and the two avatar sizes are **not** reskinned in the `:root` block: the page sets
`--accent`, `--avatar-px` and `--streamer-px` itself, at runtime, from `?accent=R,G,B`,
`?avatar=` and `?streamerpx=` or, without those, from the payload's `settings` block (the control page
changes them live), so an edit of those three lines in `:root` is overwritten. Use the URL parameters
below, or the control page.

## URL params (http-served, so they work in OBS)

Per-source overrides; precedence is **URL param → payload settings → default** (the default is the one in the
page's script, not the value in the `:root` block):

| Param | Values | Meaning |
|---|---|---|
| `?layout=` | `row` (default) \| `grid` | horizontal strip vs wrapping panel |
| `?labels=` | `1` (default) \| `0` | show/hide username labels |
| `?avatar=` / `?streamerpx=` | px | avatar sizes |
| `?accent=` | `cyan` \| `magenta` \| `neon-green` \| `R,G,B` | glow color |
| `?streamer=` | user id | streamer-first ordering override |
| `?hidewhenabsent=` | `1` \| `0` | hide everything when the streamer isn't in voice |
| `?theme=plain` | — | the second look (below) |
| `?max=` | n | cap rendered members; the rest collapse into a `+N` chip. Even without it, members that do not fit the browser source are folded into the `+N` chip automatically (the streamer stays first) |
| `?sbport=` / `?sbdebug=1` | port 1-65535 / — | transport knobs (overlay/panel-client-sb.js); a bad `?sbport` is refused, never a different host |

## The plain theme

`?theme=plain` strips the chips, scanlines, and blink animation down to bare
avatars with a thin solid speaking ring — for layouts where the default look is
too loud:

![plain grid](roster-grid-plain.png)

Effect toggles that ride `settings`: `scanlines` (chip texture) and `neonBlink`
(pulse animation) — both ignored by the plain theme, which is always quiet.

## Badges

Mute (mic-slash) and deafen (headphones-slash) are inline SVGs — no external
assets. Deafen implies mute visually, so a deafened member shows only the deafen
badge (Discord's own convention). Recolor via `--badge-bg`/`--badge-fg`; they resize
automatically with the avatar (38% of `--avatar-px` for guests, 34% of `--streamer-px` for the streamer, 18px minimum).

## Speaking glow

The glow is the shared visual language across Greenroom: the same treatment
lights the single-avatar discord mode in the guest slots
(`overlay/vdoninja-guest.html`, hardcoded neon-green there) and the roster
members (accent-colored here). Idle members sit at reduced
opacity/brightness; speaking members brighten and gain the ring + bloom.

## Nameplates

Guests with a **guest directory** entry (control page: Nameplates & Guest
Directory) get a nameplate — display name + rotating social handles — on two
surfaces: a lower-third inside `vdoninja-guest.html`, and the standalone
`nameplate.html?slot=N` source you position freely. Live guests get an entry
automatically, named after their VDO label / Discord name until you rename it, so
plates appear without prep — untick **auto-add guests** if you'd rather show a
plate only for guests you've written up (docs/PROTOCOL.md, `directoryAutoAdd`).

![nameplate](nameplate.png)

For a role camera use the same role and seat in the standalone plate URL, e.g.
`nameplate.html?role=commentator&seat=2&align=left`. The plate follows each new
occupant and disappears while that seat is open or reserved for a reconnect.
All styling options work with either selector.

The plate look lives in
`overlay/nameplate-shared.js` and routes everything through `var(--np-*,
fallback)`:

| Variable | Default | What it drives |
|---|---|---|
| `--np-accent` | `34, 211, 238` (cyan) | left edge bar + social icons — an `R, G, B` **triplet** |
| `--np-bg` | `rgba(10, 14, 18, .72)` | plate backing |
| `--np-radius` / `--np-pad` | `10px` / `8px 14px` | plate corners / padding |
| `--np-name-font` | Segoe UI stack | both text rows |
| `--np-name-size` / `--np-name-weight` / `--np-name-color` | `20px` / `700` / `#eef2f5` | display name |
| `--np-handle-size` / `--np-handle-color` | `13px` / `#b9c4cd` | social handle text |
| `--np-icon-size` | `15px` | social platform icon |

**Where to override:** `nameplate.html` declares the full set in its `:root`
block — edit there (or per-source via URL params). The guest overlay injects its
CSS from JS, so its plate is styled **via URL params only**.

URL params — `nameplate.html`:

| Param | Values | Meaning |
|---|---|---|
| `?slot=` | 1–4 (default 1) | which guest slot to follow |
| `?accent=` | `cyan` \| `magenta` \| `neon-green` \| `R,G,B` | edge bar + icon color |
| `?size=` | px | display-name font size (handle/icon scale with it) |
| `?align=` | `left` \| `center` (default) \| `right` | plate alignment in the source box |

URL params — the guest overlay's built-in lower-third (`vdoninja-guest.html`):

| Param | Values | Meaning |
|---|---|---|
| `?nameplate=` | `1` (default) \| `0` | disable the lower-third entirely |
| `?nppos=` | `bl` (default) \| `br` \| `tl` \| `tr` | which corner of the video |
| `?npaccent=` | accent name or `R,G,B` | edge bar + icon color |
| `?npsize=` | px | display-name font size |

Social platform icons are inline SVGs tinted by the accent (`currentColor`):
`twitch` `discord` `twitter` `bluesky` `youtube` `instagram` `tiktok` `website`
(the short names `x`, `yt`, `ig`, `bsky` and `tt` work too) — an unknown platform
falls back to the `website` globe. One handle renders
static; two or more rotate on a 5 s cycle.

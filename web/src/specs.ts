// The "spec sheet" beside the main menu: the player robot's stats and, for each enemy
// robot, its skill. Every number is read from the game's own rules (game.ts), so the
// sheet can't drift from what the game does.
import { Config, Q_DAMAGE, Q_PER_LEVEL, Q_COOLDOWNS, XW_DAMAGE, XW_COOLDOWNS, MW_DAMAGE, MW_COOLDOWNS } from "./game";
import { dict } from "./i18n";

const range = (a: readonly number[], unit = "") => {
  const lo = a[0], hi = a[a.length - 1];
  return lo === hi ? `${lo}${unit}` : `${lo} → ${hi}${unit}`;
};
const s = (n: number) => `${n} s`;

export function renderSpecs(el: HTMLElement) {
  const d = dict().spec;
  const c = Config;
  const row = (label: string, value: string) => `<dt>${label}</dt><dd>${value}</dd>`;
  // portraits are rendered from the 3D models by tools/portraits.mjs
  const pic = { you: "robot", q: "laser_bot", xw: "mortar_bot", mw: "plasma_bot" } as Record<string, string>;
  const card = (cls: string, name: string, kind: string, rows: string) =>
    `<section class="spec ${cls}"><header><img class="portrait" src="${import.meta.env.BASE_URL}portraits/${pic[cls]}.png" alt="" width="56" height="56">`
    + `<div><h3>${name}</h3><p class="muted small">${kind}</p></div></header><dl>${rows}</dl></section>`;
  const [names, skills] = [dict().names, dict().skills];
  el.innerHTML = `<h2>${d.title}</h2>`
    + card("you", d.player, d.playerKind,
      row(d.health, String(c.maxHp)) + row(d.speed, String(c.moveSpeed)) + row(d.hitbox, String(c.champRadius)))
    + card("q", names[0], `${skills[0]} · ${d.qKind}`,
      row(d.damage, `${range(Q_DAMAGE)} <span class="muted">(+${Q_PER_LEVEL}/${d.level})</span>`)
      + row(d.cooldown, range(Q_COOLDOWNS, " s")) + row(d.projSpeed, String(c.qSpeed))
      + row(d.size, `${c.qLength} × ${c.qWidth}`) + row(d.range, String(c.qRange)))
    + card("xw", names[1], `${skills[1]} · ${d.xwKind}`,
      row(d.damage, range(XW_DAMAGE)) + row(d.cooldown, range(XW_COOLDOWNS, " s"))
      + row(d.radius, String(c.xwRadius)) + row(d.lands, s(c.xwDelay)) + row(d.range, String(c.xwRange)))
    + card("mw", names[2], `${skills[2]} · ${d.mwKind}`,
      row(d.damage, `${range(MW_DAMAGE)} <span class="muted">/ ${s(c.mwTick)}</span>`)
      + row(d.lowHp, d.lowHpValue) + row(d.cooldown, range(MW_COOLDOWNS, " s"))
      + row(d.radius, String(c.mwRadius)) + row(d.lasts, s(c.mwDuration)) + row(d.range, String(c.mwRange)))
    + `<p class="muted small spec-note">${d.note
      .replace("{speed}", String(c.enemySpeed)).replace("{cast}", String(c.castTime))
      .replace("{every}", String(c.levelInterval)).replace("{oc}", String(c.ahPerLevel)).replace("{max}", String(c.ahMax))}</p>`;
}

// The "spec sheet" beside the main menu: the player robot's stats and, for each enemy
// robot, its attack. Every number is read from the game's own rules (game.ts), so the
// sheet can't drift from what the game does.
import { Config, enemySpeed, LASER_DAMAGE, LASER_PER_LEVEL, LASER_COOLDOWNS, MORTAR_DAMAGE, MORTAR_COOLDOWNS, PLASMA_DAMAGE, PLASMA_COOLDOWNS } from "./game";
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
  const pic = { you: "robot", laser: "laser_bot", mortar: "mortar_bot", plasma: "plasma_bot" } as Record<string, string>;
  const card = (cls: string, name: string, kind: string, rows: string) =>
    `<section class="spec ${cls}"><header><img class="portrait" src="${import.meta.env.BASE_URL}portraits/${pic[cls]}.png" alt="" width="56" height="56">`
    + `<div><h3>${name}</h3><p class="muted small">${kind}</p></div></header><dl>${rows}</dl></section>`;
  const [names, attacks] = [dict().names, dict().attacks];
  el.innerHTML = `<h2>${d.title}</h2>`
    + card("you", d.player, d.playerKind,
      row(d.health, String(c.maxHp)) + row(d.speed, String(c.moveSpeed)) + row(d.hitbox, String(c.robotRadius)))
    + card("laser", names[0], `${attacks[0]} · ${d.laserKind}`,
      row(d.damage, `${range(LASER_DAMAGE)} <span class="muted">(+${LASER_PER_LEVEL}/${d.level})</span>`)
      + row(d.cooldown, range(LASER_COOLDOWNS, " s")) + row(d.projSpeed, String(c.laserSpeed))
      + row(d.size, `${c.laserLength} × ${c.laserWidth}`) + row(d.range, String(c.laserRange)))
    + card("mortar", names[1], `${attacks[1]} · ${d.mortarKind}`,
      row(d.damage, range(MORTAR_DAMAGE)) + row(d.cooldown, range(MORTAR_COOLDOWNS, " s"))
      + row(d.radius, String(c.mortarRadius)) + row(d.lands, s(c.mortarDelay)) + row(d.range, String(c.mortarRange)))
    + card("plasma", names[2], `${attacks[2]} · ${d.plasmaKind}`,
      row(d.damage, `${range(PLASMA_DAMAGE)} <span class="muted">/ ${s(c.plasmaTick)}</span>`)
      + row(d.lowHp, d.lowHpValue) + row(d.cooldown, range(PLASMA_COOLDOWNS, " s"))
      + row(d.radius, String(c.plasmaRadius)) + row(d.lasts, s(c.plasmaDuration)) + row(d.range, String(c.plasmaRange)))
    + `<p class="muted small spec-note">${d.note
      .replace("{speed}", String(enemySpeed(c))).replace("{cast}", String(c.castTime))
      .replace("{every}", String(c.levelInterval)).replace("{oc}", String(c.ahPerLevel)).replace("{max}", String(c.ahMax))}</p>`;
}

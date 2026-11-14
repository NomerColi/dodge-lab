// English / Korean text. Static text in index.html uses data-i18n (text),
// data-i18n-html (markup), data-i18n-ph (placeholder) and data-i18n-title attributes.

import { icons } from "./icons";

export type Lang = "en" | "ko";

const en = {
  title: "Dodge Lab",
  tagline: "Three enemies, three skills, one robot. Survive as long as you can, then watch a trained AI take the same test.",
  langLabel: "Language",
  play: "Play",
  watchAi: "Watch the AI",
  help: `<b>Controls</b><div class="keys"><div class="key"><kbd>Right-click</kbd></div><div>Move there (left-click works too)</div><div class="key"><kbd>Hold</kbd></div><div>Keep moving toward the cursor</div><div class="key"><kbd>S</kbd></div><div>Stop</div><div class="key"><kbd>M</kbd></div><div>Mute</div><div class="key"><kbd>Y</kbd> / <span class="kbd-ico">${icons.lock}</span></div><div>Unlock or lock the camera</div><div class="key"><kbd>Space</kbd></div><div>Center the camera (when unlocked)</div></div><p class="tip">A <b>white ring</b> means an enemy is casting. The Archer shows where its Arrow will fly.</p><p class="tip">The AI has human-like limits: at most 10 clicks per second and a ~0.2 s reaction delay (but it reads exact positions instead of watching the screen).</p>`,
  touchHelp: `<b>Controls</b><div class="keys"><div class="key">Tap</div><div>Move there</div><div class="key">Hold</div><div>Keep moving toward your finger</div><div class="key"><kbd>Stop</kbd></div><div>Stop (bottom right)</div></div><p class="tip">A <b>white ring</b> means an enemy is casting. The Archer shows where its Arrow will fly. Turn your phone sideways for a bigger view.</p><p class="tip">The AI has human-like limits: at most 10 clicks per second and a ~0.2 s reaction delay.</p>`,
  stop: "Stop",
  legendQ: "Arrow · 138 dmg",
  legendXW: "Meteor · 115 dmg",
  legendMW: "Poison pool · 19-38 every 0.5 s",
  levelNote: `Enemies gain a level every 12 s. Their skills rank up at levels 4, 5, 7 and 9
    (MOBA-style values), and they gain 12.5 ability haste per level up to 100 at level 9, so damage
    goes up and cooldowns come down. Values above are at level 1.`,
  leaderboard: "Leaderboard",
  top10: "Top 10 players",
  top3ai: "Top 3 AI runs",
  gameOver: "Game over",
  aiDown: "The AI went down",
  survived: "s survived",
  saveAsk: "Want your time on the leaderboard? Log in or create an account.",
  username: "Username",
  password: "Password (6+ characters)",
  loginSave: "Log in & save",
  signupSave: "Create account & save",
  playAgain: "Play again",
  menu: "Menu",
  you: "You",
  aiPlaying: "AI playing",
  time: "Time",
  cpm: "Clicks/min",
  enemyLevel: "Enemy level",
  ah: "AH",
  nextIn: "next in",
  muteTitle: "Sound on/off (M)",
  camLocked: "Camera locked on the robot (Y to unlock)",
  camUnlocked: "Camera unlocked: hold Space to center on the robot (Y to lock)",
  loadingAi: "Loading the AI model...",
  aiNotTrained: "The AI hasn't been trained on this version of the game yet.",
  aiUpdated: "AI model ({model}) updated {date}",
  customGame: "Custom game",
  customNote: "Set your own rules. Custom games are saved like normal games (with these settings) but don't go on the leaderboard. The AI was trained on the normal rules only.",
  customHp: "Robot's health",
  customSpeed: "Robot's move speed",
  customAh: "Enemy ability haste",
  customAhLevel: "Normal: grows with enemy level (12.5 per level, up to 100)",
  customReset: "Reset",
  customBusy: "Busy practice",
  customBusyTitle: "Health 1000, enemy ability haste 200: skills come about twice as often",
  back: "Back",
  grows: "grows with level",
  customLabel: "custom",
  customOver: "Custom game · health {hp} · speed {speed} · AH {ah} · not on the leaderboard",
  recordNote: `Your games are saved (the game's seed and your clicks, plus your username if you are logged in)
    to train the AI on how people dodge, and to check leaderboard times.`,
  levelUp: "Enemies reached level {lv}",
  levelUpRank: "Enemies reached level {lv}: skills are now rank {rank}",
  dmg: "{n} dmg",
  perTick: "{a}-{b}/tick",
  overDetail: "{cpm} clicks per minute · best {who} time {best} s",
  whoAi: "AI",
  whoPlayer: "player",
  overDetailStage: "{cpm} clicks per minute · \"{stage}\" stage, not on the leaderboard",
  games: "({n} games)",
  noPlayers: "No players yet. Be the first!",
  aiNotPlayed: "The AI hasn't played yet",
  offline: "Online leaderboard unavailable, showing this device.",
  youRow: "You",
  noGames: "No games yet",
  noAiGames: "No AI games yet",
  hitsTitle: "What hit you",
  hitsCols: ["Skill", "Hits", "Dodged", "Damage"],
  hitsSummary: "You dodged {d} of {n} skills ({pct}%).",
  hitsSummaryAi: "The AI dodged {d} of {n} skills ({pct}%).",
  guest: "Guest",
  guestSub: "Log in to keep your scores",
  userId: "User ID",
  copy: "Copy",
  copied: "Copied",
  login: "Log in",
  signup: "Create account",
  logout: "Log out",
  close: "Close",
  pfRank: "Rank",
  pfRankVal: "#{r} of {n}",
  pfBest: "Best time",
  pfAvg: "Average",
  pfGames: "Games",
  pfJoined: "Joined",
  pfLoading: "Loading...",
  pfOffline: "The profile can't be loaded right now.",
  pfGuestNote: "Log in or create an account to get a profile with your own user ID and keep your scores on the leaderboard.",
  pfIdNote: "The user ID is unique to this account and never changes, so it tells players apart even with similar names.",
  aiStage: "AI training stage",
  stageNames: { untrained: "Untrained", early: "Early imitation", clone: "Imitation only", final: "Final" } as Record<string, string>,
  stageNotes: {
    untrained: "A fresh network before any training. Its games don't go on the leaderboard.",
    early: "After one pass over the teacher's games (behavior cloning, 1 epoch). Its games don't go on the leaderboard.",
    clone: "Behavior cloning finished, before any reinforcement learning. Its games don't go on the leaderboard.",
    final: "The current model: behavior cloning, then PPO fine-tuning.",
  } as Record<string, string>,
  stageAvg: "Average over 50 test games: {avg} s.",
  saved: "Saved! Your best is {best} s.",
  saving: "Saving to the leaderboard...",
  names: ["Archer", "Mage", "Witch"],
  skills: ["Arrow", "Meteor", "Poison pool"],
};

const ko: typeof en = {
  title: "Dodge Lab",
  tagline: "적 셋, 스킬 셋, 로봇 하나. 최대한 오래 살아남고, 같은 시험을 치르는 학습된 AI와 비교해 보세요.",
  langLabel: "언어",
  play: "플레이",
  watchAi: "AI 플레이 보기",
  help: `<b>조작법</b><div class="keys"><div class="key"><kbd>우클릭</kbd></div><div>그곳으로 이동 (좌클릭도 가능)</div><div class="key"><kbd>누르고 있기</kbd></div><div>커서 쪽으로 계속 이동</div><div class="key"><kbd>S</kbd></div><div>정지</div><div class="key"><kbd>M</kbd></div><div>음소거</div><div class="key"><kbd>Y</kbd> / <span class="kbd-ico">${icons.lock}</span></div><div>카메라 고정 해제 / 고정</div><div class="key"><kbd>스페이스</kbd></div><div>카메라를 로봇에 맞춤 (고정 해제 시)</div></div><p class="tip"><b>흰 고리</b>는 적이 스킬을 시전 중이라는 뜻입니다. 궁수는 화살이 날아갈 방향을 보여 줍니다.</p><p class="tip">AI도 사람과 비슷한 제한이 있습니다: 초당 최대 10번 클릭, 약 0.2초의 반응 지연 (다만 화면을 보는 대신 정확한 위치 값을 읽습니다).</p>`,
  touchHelp: `<b>조작법</b><div class="keys"><div class="key">탭</div><div>그곳으로 이동</div><div class="key">누르고 있기</div><div>손가락 쪽으로 계속 이동</div><div class="key"><kbd>정지</kbd></div><div>멈춤 (오른쪽 아래)</div></div><p class="tip"><b>흰 고리</b>는 적이 스킬을 시전 중이라는 뜻입니다. 궁수는 화살이 날아갈 방향을 보여 줍니다. 휴대폰을 가로로 돌리면 화면이 더 크게 보입니다.</p><p class="tip">AI도 사람과 비슷한 제한이 있습니다: 초당 최대 10번 클릭, 약 0.2초의 반응 지연.</p>`,
  stop: "정지",
  legendQ: "화살 · 피해량 138",
  legendXW: "운석 · 피해량 115",
  legendMW: "독 웅덩이 · 0.5초마다 19-38",
  levelNote: `적은 12초마다 레벨이 오릅니다. 스킬 레벨은 4, 5, 7, 9레벨에 오르고 (MOBA 스타일 수치),
    레벨마다 스킬 가속이 12.5씩 올라 9레벨에 100이 됩니다. 그래서 피해량은 커지고 재사용 대기시간은 줄어듭니다.
    위 수치는 1레벨 기준입니다.`,
  leaderboard: "순위표",
  top10: "플레이어 TOP 10",
  top3ai: "AI 기록 TOP 3",
  gameOver: "게임 오버",
  aiDown: "AI가 쓰러졌습니다",
  survived: "초 생존",
  saveAsk: "순위표에 기록을 올릴까요? 로그인하거나 계정을 만드세요.",
  username: "아이디",
  password: "비밀번호 (6자 이상)",
  loginSave: "로그인하고 저장",
  signupSave: "계정 만들고 저장",
  playAgain: "다시 하기",
  menu: "메뉴",
  you: "나",
  aiPlaying: "AI 플레이 중",
  time: "시간",
  cpm: "분당 클릭",
  enemyLevel: "적 레벨",
  ah: "스킬 가속",
  nextIn: "다음 레벨까지",
  muteTitle: "소리 켜기/끄기 (M)",
  camLocked: "카메라가 로봇에 고정됨 (Y로 해제)",
  camUnlocked: "카메라 고정 해제: 스페이스를 누르고 있으면 로봇으로 이동 (Y로 고정)",
  loadingAi: "AI 모델을 불러오는 중...",
  aiNotTrained: "AI가 아직 이 버전의 게임으로 학습되지 않았습니다.",
  aiUpdated: "AI 모델({model}) 업데이트: {date}",
  customGame: "사용자 설정 게임",
  customNote: "규칙을 직접 정하세요. 사용자 설정 게임도 (이 설정과 함께) 기록되지만 순위표에는 오르지 않습니다. AI는 기본 규칙으로만 학습했습니다.",
  customHp: "로봇 체력",
  customSpeed: "로봇 이동 속도",
  customAh: "적 스킬 가속",
  customAhLevel: "기본: 적 레벨에 따라 증가 (레벨당 12.5, 최대 100)",
  customReset: "초기화",
  customBusy: "바쁜 연습",
  customBusyTitle: "체력 1000, 적 스킬 가속 200: 스킬이 약 두 배 자주 날아옵니다",
  back: "뒤로",
  grows: "레벨에 따라 증가",
  customLabel: "사용자 설정",
  customOver: "사용자 설정 게임 · 체력 {hp} · 속도 {speed} · 스킬 가속 {ah} · 순위표 제외",
  recordNote: `플레이 기록(게임 시드와 클릭, 로그인한 경우 아이디)은 사람들이 스킬을 피하는 방법을 AI에게
    학습시키고 순위표 기록을 확인하는 데 저장됩니다.`,
  levelUp: "적이 {lv}레벨이 되었습니다",
  levelUpRank: "적이 {lv}레벨이 되었습니다: 스킬 레벨 {rank}",
  dmg: "피해 {n}",
  perTick: "틱당 {a}-{b}",
  overDetail: "분당 클릭 {cpm}회 · {who} 최고 기록 {best}초",
  whoAi: "AI",
  whoPlayer: "플레이어",
  overDetailStage: "분당 클릭 {cpm}회 · \"{stage}\" 단계, 순위표에 오르지 않음",
  games: "({n}판)",
  noPlayers: "아직 플레이어가 없습니다. 첫 번째가 되어 보세요!",
  aiNotPlayed: "AI가 아직 플레이하지 않았습니다",
  offline: "온라인 순위표를 불러올 수 없어 이 기기의 기록을 보여 줍니다.",
  youRow: "나",
  noGames: "아직 기록이 없습니다",
  noAiGames: "아직 AI 기록이 없습니다",
  hitsTitle: "무엇에 맞았나",
  hitsCols: ["스킬", "맞음", "피함", "피해"],
  hitsSummary: "스킬 {n}개 중 {d}개를 피했습니다 ({pct}%).",
  hitsSummaryAi: "AI가 스킬 {n}개 중 {d}개를 피했습니다 ({pct}%).",
  guest: "게스트",
  guestSub: "로그인하고 기록을 남기세요",
  userId: "사용자 ID",
  copy: "복사",
  copied: "복사됨",
  login: "로그인",
  signup: "계정 만들기",
  logout: "로그아웃",
  close: "닫기",
  pfRank: "순위",
  pfRankVal: "{n}명 중 {r}위",
  pfBest: "최고 기록",
  pfAvg: "평균",
  pfGames: "게임 수",
  pfJoined: "가입일",
  pfLoading: "불러오는 중...",
  pfOffline: "지금은 프로필을 불러올 수 없습니다.",
  pfGuestNote: "로그인하거나 계정을 만들면 고유한 사용자 ID가 있는 프로필이 생기고 기록이 순위표에 남습니다.",
  pfIdNote: "사용자 ID는 계정마다 고유하고 바뀌지 않아서, 이름이 비슷해도 플레이어를 구분할 수 있습니다.",
  aiStage: "AI 학습 단계",
  stageNames: { untrained: "학습 전", early: "초기 모방", clone: "모방 학습만", final: "최종" } as Record<string, string>,
  stageNotes: {
    untrained: "학습하기 전의 새 신경망입니다. 이 단계의 게임은 순위표에 오르지 않습니다.",
    early: "교사의 게임을 한 번만 본 상태입니다 (행동 복제 1 epoch). 이 단계의 게임은 순위표에 오르지 않습니다.",
    clone: "행동 복제를 마치고 강화 학습은 하기 전입니다. 이 단계의 게임은 순위표에 오르지 않습니다.",
    final: "현재 모델: 행동 복제 후 PPO로 미세 조정했습니다.",
  } as Record<string, string>,
  stageAvg: "테스트 게임 50판 평균: {avg}초.",
  saved: "저장했습니다! 최고 기록은 {best}초입니다.",
  saving: "순위표에 저장하는 중...",
  names: ["궁수", "마법사", "마녀"],
  skills: ["화살", "운석", "독 웅덩이"],
};

type Key = { [K in keyof typeof en]: (typeof en)[K] extends string ? K : never }[keyof typeof en];

let lang: Lang = "en";
try { lang = localStorage.getItem("dodge-lang") === "ko" ? "ko" : "en"; } catch { /* storage blocked */ }

export function getLang(): Lang { return lang; }
export const dict = () => (lang === "ko" ? ko : en);

export function t(key: Key, vars: Record<string, string | number> = {}): string {
  return (dict()[key] as string).replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ""));
}

const listeners: (() => void)[] = [];
export function onLangChange(f: () => void) { listeners.push(f); }

export function setLang(l: Lang) {
  lang = l;
  try { localStorage.setItem("dodge-lang", l); } catch { /* storage blocked */ }
  applyStatic();
  listeners.forEach((f) => f());
}

// fill in every element marked in index.html
export function applyStatic() {
  document.documentElement.lang = lang;
  document.title = t("title");
  document.querySelectorAll<HTMLElement>("[data-i18n]").forEach((el) => { el.textContent = t(el.dataset.i18n as Key); });
  document.querySelectorAll<HTMLElement>("[data-i18n-html]").forEach((el) => { el.innerHTML = t(el.dataset.i18nHtml as Key); });
  document.querySelectorAll<HTMLInputElement>("[data-i18n-ph]").forEach((el) => { el.placeholder = t(el.dataset.i18nPh as Key); });
  document.querySelectorAll<HTMLElement>("[data-i18n-title]").forEach((el) => { el.title = t(el.dataset.i18nTitle as Key); });
  document.querySelectorAll<HTMLElement>("[data-lang]").forEach((el) => el.classList.toggle("active", el.dataset.lang === lang));
}

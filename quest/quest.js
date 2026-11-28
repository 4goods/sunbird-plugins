(() => {
  globalThis.__sunbirdQuestsStop?.();

  const SUPPORTED = ["WATCH_VIDEO", "WATCH_VIDEO_ON_MOBILE", "PLAY_ON_DESKTOP", "STREAM_ON_DESKTOP", "PLAY_ACTIVITY"];
  const VIDEO = new Set(["WATCH_VIDEO", "WATCH_VIDEO_ON_MOBILE"]);
  const HEARTBEAT = new Set(["PLAY_ON_DESKTOP", "STREAM_ON_DESKTOP"]);
  const DESKTOP = new Set(["windows", "linux", "macos"]);
  const VIDEO_SPEED = 7;
  const VIDEO_INTERVAL_MS = 7000;
  const HEARTBEAT_INTERVAL_MS = 20000;

  let running = false;
  let ticking = false;
  let cancelled = false;
  let stopped = false;
  let channelId = null;
  let work = [];
  let total = 0;
  let failed = 0;

  globalThis.__sunbirdQuestsStop = () => {
    stopped = true;
    cancelled = true;
    work = [];
  };

  const pick = (obj, snake, camel) => obj?.[snake] ?? obj?.[camel];
  const statusOf = (quest) => quest.user_status ?? quest.userStatus ?? null;
  const configOf = (quest) => quest.config ?? {};

  const tasksOf = (quest) => {
    const config = configOf(quest);
    return (pick(config, "task_config_v2", "taskConfigV2") ?? pick(config, "task_config", "taskConfig"))?.tasks ?? {};
  };

  const taskNameOf = (quest) => {
    const tasks = tasksOf(quest);
    return SUPPORTED.find((name) => tasks[name] != null) ?? null;
  };

  const questNameOf = (quest) => pick(configOf(quest).messages ?? {}, "quest_name", "questName") ?? `Quest ${quest.id}`;

  const progressOf = (status, taskName) => {
    const progress = status?.progress ?? {};
    const value = Number(
      progress[taskName]?.value ?? pick(status ?? {}, "stream_progress_seconds", "streamProgressSeconds") ?? 0,
    );
    return Number.isFinite(value) ? value : 0;
  };

  const isCompletable = (quest) => {
    const status = statusOf(quest);
    const enrolled = pick(status ?? {}, "enrolled_at", "enrolledAt");
    if (!enrolled || pick(status ?? {}, "completed_at", "completedAt")) return false;
    const expires = Date.parse(pick(configOf(quest), "expires_at", "expiresAt") ?? "");
    if (Number.isFinite(expires) && expires <= Date.now()) return false;
    return taskNameOf(quest) !== null;
  };

  const fatal = (message) => {
    const err = new Error(message);
    err.fatal = true;
    throw err;
  };

  const json = (res) => {
    try {
      return res.json();
    } catch {
      return null;
    }
  };

  const apiGet = async (path) => {
    const res = await phoenix.discord.get(path);
    if (!res.ok) throw new Error(`Discord answered ${res.status} for GET ${path}`);
    return json(res);
  };

  const apiPost = async (path, body) => {
    const res = await phoenix.discord.post(path, body);
    if (!res.ok) throw new Error(`Discord answered ${res.status} for POST ${path}`);
    return json(res);
  };

  const findChannelId = async () => {
    if (channelId) return channelId;
    const dms = await apiGet("/users/@me/channels").catch(() => []);
    const dm = Array.isArray(dms) ? (dms.find((c) => c?.type === 1 || c?.type === 3) ?? dms[0]) : null;
    if (dm?.id) return (channelId = dm.id);
    const guilds = await apiGet("/users/@me/guilds").catch(() => []);
    for (const guild of (Array.isArray(guilds) ? guilds : []).slice(0, 3)) {
      const channels = await apiGet(`/guilds/${guild.id}/channels`).catch(() => []);
      const voice = (Array.isArray(channels) ? channels : []).find((c) => c?.type === 2);
      if (voice?.id) return (channelId = voice.id);
    }
    return null;
  };

  const toItem = (quest) => {
    const taskName = taskNameOf(quest);
    const taskData = tasksOf(quest)[taskName] ?? {};
    const status = statusOf(quest) ?? {};
    return {
      quest,
      taskName,
      name: questNameOf(quest),
      needed: Number(taskData.target ?? 0),
      done: progressOf(status, taskName),
      enrolledAt: Date.parse(pick(status, "enrolled_at", "enrolledAt") ?? ""),
      lastPost: 0,
      lastBeat: 0,
      failures: 0,
      failed: false,
    };
  };

  const stepVideo = async (item) => {
    const now = Date.now();
    if (now - item.lastPost < VIDEO_INTERVAL_MS) return;
    const elapsed = Number.isFinite(item.enrolledAt) ? Math.floor((now - item.enrolledAt) / 1000) : NaN;
    const base = Number.isFinite(elapsed) && elapsed > item.done ? elapsed : item.done;
    const target = Math.min(item.needed, base + VIDEO_SPEED);
    if (target <= item.done) return;
    item.lastPost = now;
    const timestamp = Math.min(item.needed, target + Math.random());
    const status = await apiPost(`/quests/${item.quest.id}/video-progress`, { timestamp });
    item.done = target;
    phoenix.log.info(`Quest progress: ${item.done}/${item.needed} (${item.name})`);
    const completed = !!pick(status ?? {}, "completed_at", "completedAt");
    if (!completed && item.done >= item.needed) {
      await apiPost(`/quests/${item.quest.id}/video-progress`, { timestamp: item.needed });
    }
  };

  const stepHeartbeat = async (item) => {
    if (!DESKTOP.has(phoenix.platform)) fatal("needs the desktop app");
    const now = Date.now();
    if (now - item.lastBeat < HEARTBEAT_INTERVAL_MS) return;
    const taskData = tasksOf(item.quest)[item.taskName] ?? {};
    const appId = configOf(item.quest).application?.id ?? taskData.applications?.[0]?.id;
    if (!appId) fatal("no application id for this quest");
    item.lastBeat = now;
    const body = { application_id: appId, terminal: false };
    if (item.taskName === "STREAM_ON_DESKTOP") body.stream_key = `call:${(await findChannelId()) ?? item.quest.id}:1`;
    const status = await apiPost(`/quests/${item.quest.id}/heartbeat`, body);
    const value = status?.progress?.[item.taskName]?.value ?? pick(status ?? {}, "stream_progress_seconds", "streamProgressSeconds");
    item.done = Number.isFinite(Number(value)) ? Number(value) : item.done;
    phoenix.log.info(`Quest progress: ${item.done}/${item.needed} (${item.name})`);
    if (item.done >= item.needed) {
      await apiPost(`/quests/${item.quest.id}/heartbeat`, { ...body, terminal: true });
    }
  };

  const stepActivity = async (item) => {
    if (!DESKTOP.has(phoenix.platform)) fatal("needs the desktop app");
    const now = Date.now();
    if (now - item.lastBeat < HEARTBEAT_INTERVAL_MS) return;
    const id = await findChannelId();
    if (!id) fatal("no private or voice channel to report the activity in");
    item.lastBeat = now;
    const streamKey = `call:${id}:1`;
    const status = await apiPost(`/quests/${item.quest.id}/heartbeat`, { stream_key: streamKey, terminal: false });
    const value = status?.progress?.PLAY_ACTIVITY?.value;
    item.done = Number.isFinite(Number(value)) ? Number(value) : item.done;
    phoenix.log.info(`Quest progress: ${item.done}/${item.needed} (${item.name})`);
    if (item.done >= item.needed) {
      await apiPost(`/quests/${item.quest.id}/heartbeat`, { stream_key: streamKey, terminal: true });
    }
  };

  const step = async (item) => {
    if (item.done >= item.needed) return;
    if (VIDEO.has(item.taskName)) return stepVideo(item);
    if (HEARTBEAT.has(item.taskName)) return stepHeartbeat(item);
    if (item.taskName === "PLAY_ACTIVITY") return stepActivity(item);
  };

  const runTick = async () => {
    try {
      for (const item of [...work]) {
        if (stopped || cancelled) break;
        if (item.done >= item.needed || item.failed) continue;
        try {
          await step(item);
        } catch (err) {
          const message = String(err?.message ?? err);
          if (err?.fatal) {
            item.failed = true;
            failed++;
            phoenix.log.warn(`Quest ${item.quest.id} skipped: ${message}`);
          } else {
            item.failures++;
            if (item.failures >= 5) {
              item.failed = true;
              failed++;
              phoenix.log.warn(`Quest ${item.quest.id} gave up: ${message}`);
            } else {
              phoenix.log.warn(`Quest ${item.quest.id} will retry: ${message}`);
            }
          }
        }
      }
      work = work.filter((item) => item.done < item.needed && !item.failed);
      if (cancelled) {
        work = [];
        running = false;
        phoenix.ui.toast("Quest completer stopped");
      } else if (!work.length) {
        running = false;
        const finished = total - failed;
        if (failed) {
          phoenix.log.info(`Finished ${finished}/${total} quest(s), ${failed} failed`);
          phoenix.ui.toast(`${finished} finished, ${failed} failed. See the log`);
        } else {
          phoenix.log.info(`Finished ${finished} quest(s)`);
          phoenix.ui.toast(`Finished ${finished} quest(s). Claim the rewards in Gift Inventory`);
        }
      }
    } finally {
      ticking = false;
    }
  };

  const tick = () => {
    if (stopped || ticking || !work.length) return;
    ticking = true;
    void runTick();
  };

  const runAll = async () => {
    if (stopped) return;
    if (running) {
      tick();
      return;
    }
    running = true;
    cancelled = false;
    failed = 0;
    total = 0;
    work = [];
    try {
      phoenix.log.info("Reading quests");
      const data = await apiGet("/quests/@me");
      if (stopped) return;
      const all = Array.isArray(data?.quests) ? data.quests : [];
      const quests = all.filter(isCompletable);
      if (!quests.length) {
        running = false;
        const pending = all.filter(
          (quest) => !pick(statusOf(quest) ?? {}, "enrolled_at", "enrolledAt") && taskNameOf(quest),
        ).length;
        phoenix.log.info("No uncompleted quests");
        phoenix.ui.toast(pending ? "Accept a quest in Discord first" : "No uncompleted quests");
        return;
      }
      work = quests.map(toItem).filter((item) => item.needed > 0);
      total = work.length;
      if (!total) {
        running = false;
        phoenix.ui.toast("No quests with a target");
        return;
      }
      phoenix.log.info(`Completing ${total} quest(s)`);
      tick();
    } catch (err) {
      running = false;
      const message = String(err?.message ?? err);
      phoenix.log.warn(`Quest completer: ${message}`);
      phoenix.ui.toast(`Quest completer: ${message}`);
    }
  };

  for (const name of [
    "messageCreate",
    "messageUpdate",
    "typingStart",
    "presenceUpdate",
    "voiceStateUpdate",
    "channelCreate",
    "channelUpdate",
    "guildCreate",
    "guildUpdate",
    "relationshipUpdate",
    "guildMemberAdd",
    "guildMemberUpdate",
    "messageReactionAdd",
    "messageReactionRemove",
    "questsUserStatusUpdate",
  ]) {
    const sig = phoenix.gateway[name];
    if (sig) phoenix.on(sig, tick);
  }
  try {
    phoenix.gateway.onSend(1, tick);
  } catch (err) {
    phoenix.log.warn(`gateway heartbeat tick: ${String(err?.message ?? err)}`);
  }
  phoenix.ui.onEvent("press", tick);

  void runAll();
})();

// Runs the assistants: one job at a time per room (a talk or a build), with stop, shutdown and restart recovery.
import { AGENTS, ask, bothAgreed, buildPrompt, checkFolder, killTree, nextSpeaker } from "./agents.mjs";
import { recoverBuild, runBuild } from "./build.mjs";

export function createRunner({ store, live }) {
  function addMessage(id, from, text, extra) {
    const m = store.addMessage(id, from, text, extra);
    live.toRoom(id, "message", m);
    live.roomsChanged();
    return m;
  }

  /** Tell the open pages a room's saved details changed. */
  function announce(id) {
    live.toRoom(id, "room", store.readMeta(id));
    live.roomsChanged();
  }

  const watch = (id) => (child) => {
    const state = live.room(id);
    state.children.add(child);
    child.on("close", () => state.children.delete(child));
    if (state.stop) killTree(child); // Stop was pressed in the moment before this one started
  };

  /**
   * A short job that must not overlap a talk or a build (merging, discarding, suggesting a split). The room counts as
   * busy while it runs. Unlike `exclusive`, its result or error goes back to the caller.
   */
  async function hold(id, job) {
    live.setStatus(id, { running: true, speaker: null, stop: false });
    try {
      return await job(watch(id));
    } finally {
      live.setStatus(id, { running: false, speaker: null });
    }
  }

  async function exclusive(id, job) {
    const state = live.room(id);
    if (state.running) return;
    live.setStatus(id, { running: true, speaker: null, stop: false });
    try {
      await job(state);
    } catch (e) {
      if (store.has(id)) addMessage(id, "system", e.message);
    } finally {
      live.setStatus(id, { running: false, speaker: null });
      if (store.has(id)) announce(id);
    }
  }

  const talk = (id, rounds) =>
    exclusive(id, async (state) => {
      for (let i = 0; i < rounds && !state.stop; i++) {
        const room = store.readMeta(id);
        // Before every turn, not only the first: the folder may have been made private in Settings since the talk began.
        const closed = checkFolder(room.folder);
        if (closed) throw new Error(closed);
        const messages = store.readMessages(id);
        if (i > 0 && bothAgreed(messages)) break;
        const speaker = nextSpeaker(messages, room.first);
        live.setStatus(id, { speaker });
        try {
          const reply = await ask(speaker, buildPrompt(room, speaker, messages), room, watch(id), { onEvent: (e) => live.stream(id, speaker, e) });
          if (state.stop) break;
          addMessage(id, speaker, reply, { model: AGENTS[speaker].model(room) });
          if (bothAgreed(store.readMessages(id))) break;
        } catch (e) {
          if (!state.stop) addMessage(id, "system", e.message);
          break;
        }
      }
    });

  const build = (id, options) =>
    exclusive(id, (state) => {
      const room = store.readMeta(id);
      return runBuild(
        {
          id, room, state, build: room.build,
          watch: watch(id),
          onEvent: (who) => (e) => live.stream(id, who, e),
          readMessages: () => store.readMessages(id),
          addMessage: (from, text, extra) => addMessage(id, from, text, extra),
          setStatus: (speaker) => live.setStatus(id, { speaker }),
          saveBuild: (b) => {
            store.updateMeta(id, { build: b });
            announce(id);
          },
        },
        options,
      );
    });

  /** Stop whatever a room is doing. Returns whether anything was running. */
  function stop(id) {
    const state = live.room(id);
    state.stop = true;
    for (const child of state.children) killTree(child);
    return state.running;
  }

  const stopAll = () => live.runningIds().forEach(stop);

  /** After a restart: builds that were mid-work are marked stopped or failed, with a note in the room. */
  function recover() {
    let fixed = 0;
    for (const { id, build: saved } of store.list()) {
      const next = recoverBuild(saved);
      if (!next) continue;
      store.updateMeta(id, { build: next });
      const how = next.stage === "stopped" ? "Press Continue to carry on, or Discard." : "Discard this build, then start it again.";
      store.addMessage(id, "system", `The app closed while they were building. ${how} Your project was not changed.`);
      fixed++;
    }
    return fixed;
  }

  return { addMessage, announce, talk, build, hold, stop, stopAll, recover };
}

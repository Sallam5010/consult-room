// What is happening right now: who is speaking in each room, the reply being written, and the open pages listening.
// Each page holds ONE event stream (browsers allow only six connections to a site), which carries the app-wide
// "rooms" events plus everything from the room that page has open.
const FLUSH_MS = 80; // replies arrive a few characters at a time; they are passed on in small batches
const PARTIAL_LIMIT = 200_000;
const PING_MS = 25_000;

export function createLive() {
  const rooms = new Map(); // id -> state
  const clients = new Set(); // { res, room }

  const blank = () => ({ running: false, speaker: null, stop: false, children: new Set(), partial: {}, pending: {}, timer: null });
  const room = (id) => rooms.get(id) ?? rooms.set(id, blank()).get(id);
  const status = (id) => ({ running: room(id).running, speaker: room(id).speaker });

  const write = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const toRoom = (id, event, data) => {
    for (const c of clients) if (c.room === id) write(c.res, event, data);
  };
  const toAll = (event, data) => {
    for (const c of clients) write(c.res, event, data);
  };

  // The room list changed (a new message, a status, a rename…): pages reload it. Bursts collapse into one notice.
  let roomsTimer = null;
  function roomsChanged() {
    roomsTimer ??= setTimeout(() => {
      roomsTimer = null;
      toAll("rooms", {});
    }, 150);
  }

  function flush(id) {
    const state = room(id);
    clearTimeout(state.timer);
    state.timer = null;
    for (const [speaker, text] of Object.entries(state.pending)) if (text) toRoom(id, "delta", { speaker, text });
    state.pending = {};
  }

  /** One event from an assistant's live output (see stream.mjs). */
  function stream(id, speaker, event) {
    const state = room(id);
    const p = (state.partial[speaker] ??= { text: "", activity: "" });
    if (event.type === "delta") {
      p.text = `${p.text}${event.text}`.slice(-PARTIAL_LIMIT);
      p.activity = "";
      state.pending[speaker] = `${state.pending[speaker] ?? ""}${event.text}`;
      state.timer ??= setTimeout(() => flush(id), FLUSH_MS);
    } else if (event.type === "reset") {
      delete state.pending[speaker];
      p.text = "";
      toRoom(id, "stream", { speaker, ...p });
    } else if (event.type === "activity") {
      p.activity = event.text;
      toRoom(id, "activity", { speaker, text: event.text });
    }
  }

  function clearStream(id) {
    const state = room(id);
    clearTimeout(state.timer);
    Object.assign(state, { partial: {}, pending: {}, timer: null });
  }

  function setStatus(id, patch) {
    Object.assign(room(id), patch);
    clearStream(id);
    toRoom(id, "status", status(id));
    roomsChanged();
  }

  /** A page starts listening. It gets the room's status and whatever is half-written, so a reload misses nothing. */
  function connect(req, res, id = null) {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive", "x-accel-buffering": "no" });
    const client = { res, room: id };
    if (id) {
      flush(id); // send what is waiting to the pages already listening, so this page isn't sent it twice
      write(res, "status", status(id));
      for (const [speaker, p] of Object.entries(room(id).partial)) write(res, "stream", { speaker, ...p });
    }
    clients.add(client);
    const ping = setInterval(() => res.write(": ping\n\n"), PING_MS);
    req.on("close", () => {
      clearInterval(ping);
      clients.delete(client);
    });
  }

  function closeAll() {
    for (const c of clients) c.res.end();
    clients.clear();
  }

  const runningIds = () => [...rooms].filter(([, s]) => s.running).map(([id]) => id);

  return { room, status, toRoom, roomsChanged, stream, setStatus, connect, closeAll, runningIds };
}

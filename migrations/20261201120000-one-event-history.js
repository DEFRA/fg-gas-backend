import { convertBoxes } from "../src/events/one-event-history.js";

// One way: the records move into each event's history, and the fields they
// were kept in go. Running it again changes nothing.
export const up = (db) => convertBoxes(db);

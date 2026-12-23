// A phone that is no longer signed up signs itself up again, as long as alerts are still allowed on it.
import { beforeEach, expect, it, vi } from "vitest";

const posted: string[] = [];
vi.mock("@/lib/api", () => ({
  pushApi: {
    vapid: async () => ({ publicKey: "AQID" }), // the bytes 1, 2, 3
    subscribe: async ({ endpoint }: { endpoint: string }) => void posted.push(endpoint),
  },
}));

let permission: NotificationPermission;
let held: object | null;
const signUpFor = (endpoint: string, key: number[]) => ({
  options: { applicationServerKey: new Uint8Array(key).buffer },
  toJSON: () => ({ endpoint }),
  unsubscribe: async () => {
    held = null;
    return true;
  },
});
const pushManager = {
  getSubscription: async () => held,
  subscribe: async () => (held = signUpFor("new", [1, 2, 3])),
};
const Notification = { get permission() { return permission; } };
vi.stubGlobal("Notification", Notification);
vi.stubGlobal("window", { PushManager: {}, Notification, atob });
// A worker that is still installing when the app asks: signing up has to wait for it.
const ready = new Promise((resolve) => setTimeout(() => resolve({ pushManager }), 5));
vi.stubGlobal("navigator", { serviceWorker: { getRegistration: async () => ({}), ready } });

beforeEach(() => {
  posted.length = 0;
  permission = "granted";
  vi.resetModules(); // it asks once per page load
});
const openApp = async () => (await import("@/lib/pushClient")).syncPush();

it.each([
  ["is still signed up", signUpFor("mine", [1, 2, 3]), "mine"],
  ["was dropped by the phone", null, "new"],
  ["is for a key the server no longer has", signUpFor("old", [9, 9, 9]), "new"],
])("tells the server where to reach a phone that %s", async (_which, before, endpoint) => {
  held = before;
  expect(await openApp()).toBe(true);
  expect(posted).toEqual([endpoint]);
});

it.each(["default", "denied"] as const)("leaves a phone alone when alerts are %s there", async (answer) => {
  permission = answer;
  held = null;
  expect(await openApp()).toBe(false);
  expect([held, posted]).toEqual([null, []]);
});

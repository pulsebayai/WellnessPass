// 09 S7 (batch W-CLOCK): emulate a phone whose time zone is not IST, inside jest.
// Why not `process.env.TZ`: jest gives each test file a sandboxed `process.env`, so assigning TZ there does not reach
// V8; proven locally (22 Dec) on a workspace in Asia/Calcutta, where `new Date(0).getTimezoneOffset()` stayed −330
// after `process.env.TZ = 'America/New_York'`. CI runners are UTC, so a device-local formatter would also pass by
// accident in IST and fail only by luck elsewhere.
// This helper replaces the LOCAL getters of Date (getHours, getDate, getTimezoneOffset, …) with a fixed UTC−05:00
// zone (New York, winter). The UTC getters and getTime are untouched, so a formatter that applies the fixed +05:30
// offset itself is unaffected, and one that reads the device's local time shows New York time and fails.
const OFFSET_MIN = 300; // getTimezoneOffset() of UTC−05:00

const LOCAL_TO_UTC = {
  getFullYear: 'getUTCFullYear',
  getMonth: 'getUTCMonth',
  getDate: 'getUTCDate',
  getDay: 'getUTCDay',
  getHours: 'getUTCHours',
  getMinutes: 'getUTCMinutes',
  getSeconds: 'getUTCSeconds',
  getMilliseconds: 'getUTCMilliseconds',
} as const;

type Getter = (this: Date, ...args: number[]) => number;

/** Installs the UTC−05:00 device zone on every Date prototype in the chain; returns the restore function. */
export function forceNonIstDeviceZone(): () => void {
  const restores: Array<() => void> = [];
  const protos: object[] = [];
  for (let p: object | null = Object.getPrototypeOf(new Date(0)); p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
    protos.push(p);
  }
  const owner = (name: string) => protos.find((p) => Object.prototype.hasOwnProperty.call(p, name)) as Record<string, Getter>;
  const utc = (name: string) => owner(name)[name]!;
  const getTime = utc('getTime');
  const shifted = (d: Date) => {
    const shiftedDate = new Date(0);
    utc('setTime').call(shiftedDate, getTime.call(d) - OFFSET_MIN * 60_000);
    return shiftedDate;
  };
  for (const [local, utcName] of Object.entries(LOCAL_TO_UTC)) {
    const utcGetter = utc(utcName);
    for (const p of protos.filter((x) => Object.prototype.hasOwnProperty.call(x, local))) {
      const target = p as Record<string, Getter>;
      const original = target[local]!;
      target[local] = function (this: Date) {
        return utcGetter.call(shifted(this));
      };
      restores.push(() => {
        target[local] = original;
      });
    }
  }
  for (const p of protos.filter((x) => Object.prototype.hasOwnProperty.call(x, 'getTimezoneOffset'))) {
    const target = p as Record<string, Getter>;
    const original = target.getTimezoneOffset!;
    target.getTimezoneOffset = function () {
      return OFFSET_MIN;
    };
    restores.push(() => {
      target.getTimezoneOffset = original;
    });
  }
  return () => {
    for (const r of restores.reverse()) r();
  };
}

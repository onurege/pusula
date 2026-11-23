import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { runReadOnlyMock } = vi.hoisted(() => ({ runReadOnlyMock: vi.fn() }));

vi.mock("../db.js", () => ({ runReadOnly: runReadOnlyMock }));
vi.mock("../tenant/index.js", () => ({ getTenantConfig: () => ({ demoData: false }) }));

import { authenticateStDemo, authenticateUserST, listStDemoReps } from "../st-auth.js";
import { signSession, univeraCustomEncrypt, verifySession } from "../auth.js";

const REP_ROW = { LNGSTKOD: 33, LNGDISTKOD: 90, TXTSTAD: "Ayşe" };

beforeEach(() => runReadOnlyMock.mockReset());
afterEach(() => vi.unstubAllEnvs());

describe("authenticateStDemo", () => {
  it("bayrak kapalıyken (varsayılan) DB'ye gitmeden null döner", async () => {
    expect(await authenticateStDemo(33)).toBeNull();
    expect(runReadOnlyMock).not.toHaveBeenCalled();
  });

  it("bayrak açıkken aktif temsilciyi st oturumuna çevirir", async () => {
    vi.stubEnv("ALLOW_ST_DEMO_LOGIN", "1");
    runReadOnlyMock.mockResolvedValueOnce({ rows: [REP_ROW] });

    const session = await authenticateStDemo(33);

    expect(session).toMatchObject({ role: "st", lngStKod: 33, lngDistKod: 90, allowedDistKods: [] });
    expect(runReadOnlyMock.mock.calls[0]![0]).toContain("LNGSTKOD = 33");
  });

  it.each(["33; DROP TABLE x", 1.5, Number.NaN, null])("tam sayı olmayan %s reddedilir", async (bad) => {
    vi.stubEnv("ALLOW_ST_DEMO_LOGIN", "1");
    expect(await authenticateStDemo(bad)).toBeNull();
    expect(runReadOnlyMock).not.toHaveBeenCalled();
  });
});

describe("authenticateUserST", () => {
  it("doğru şifre + bağlı temsilci → st oturumu", async () => {
    runReadOnlyMock
      .mockResolvedValueOnce({
        rows: [{ LNGKOD: 7, TXTKULLANICIISIM: "ayse", TXTPASSWORD: univeraCustomEncrypt("321") }],
      })
      .mockResolvedValueOnce({ rows: [REP_ROW] });

    const session = await authenticateUserST("ayse", "321");

    expect(session).toMatchObject({ userId: 7, role: "st", lngStKod: 33, lngDistKod: 90 });
    expect(runReadOnlyMock.mock.calls[1]![0]).toContain("LNGKULLANICIKOD = 7");
  });

  it("yanlış şifre → null, temsilci sorgusuna gidilmez", async () => {
    runReadOnlyMock.mockResolvedValueOnce({
      rows: [{ LNGKOD: 7, TXTKULLANICIISIM: "ayse", TXTPASSWORD: univeraCustomEncrypt("321") }],
    });
    expect(await authenticateUserST("ayse", "wrong")).toBeNull();
    expect(runReadOnlyMock).toHaveBeenCalledTimes(1);
  });

  it("temsilciye bağlı olmayan kullanıcı → null", async () => {
    runReadOnlyMock
      .mockResolvedValueOnce({ rows: [{ LNGKOD: 7, TXTKULLANICIISIM: "u", TXTPASSWORD: univeraCustomEncrypt("321") }] })
      .mockResolvedValueOnce({ rows: [] });
    expect(await authenticateUserST("u", "321")).toBeNull();
  });

  it("kullanıcı adındaki tek tırnak escape edilir", async () => {
    runReadOnlyMock.mockResolvedValueOnce({ rows: [] });
    await authenticateUserST("o'brien", "x");
    expect(runReadOnlyMock.mock.calls[0]![0]).toContain("'o''brien'");
  });
});

describe("listStDemoReps", () => {
  it("bayrak kapalıyken boş", async () => {
    expect(await listStDemoReps()).toEqual([]);
    expect(runReadOnlyMock).not.toHaveBeenCalled();
  });
});

describe("oturum JWT'si", () => {
  it("lngStKod + lngDistKod taşır; lngStKod'suz st oturumu reddedilir", async () => {
    const token = await signSession({
      userId: 0, username: "st-33", displayName: null, role: "st", allowedDistKods: [], lngStKod: 33, lngDistKod: 90,
    });
    expect(await verifySession(token)).toMatchObject({ role: "st", lngStKod: 33, lngDistKod: 90 });

    const forged = await signSession({
      userId: 0, username: "x", displayName: null, role: "st", allowedDistKods: [],
    });
    expect(await verifySession(forged)).toBeNull();
  });

  it("merkez oturumu etkilenmez", async () => {
    const token = await signSession({
      userId: 1, username: "m", displayName: "M", role: "merkez", allowedDistKods: [1, 2],
    });
    expect(await verifySession(token)).toMatchObject({ role: "merkez", allowedDistKods: [1, 2], lngStKod: undefined });
  });
});

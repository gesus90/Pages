import { expect, it } from "vitest";

import { PicaAcpThreadWatch } from "./PicaAcpThreadWatch";

it("resolves once an active thread became inactive", async () => {
  const watch = new PicaAcpThreadWatch();
  const controller = new AbortController();
  const waiting = watch.ended(controller.signal);
  watch.observe(false);
  watch.observe(true);
  watch.observe(false);
  await expect(waiting).resolves.toBeUndefined();
  await expect(watch.ended(controller.signal)).resolves.toBeUndefined();
});

it("ignores an inactive status before any activity", () => {
  const watch = new PicaAcpThreadWatch();
  watch.observe(false);
  watch.observe(true);
  watch.observe(false);
  watch.reset();
  expect(() => watch.close()).not.toThrow();
});

it("rejects a waiting turn when the adapter closes", async () => {
  const watch = new PicaAcpThreadWatch();
  const waiting = watch.ended(new AbortController().signal);
  watch.close();
  await expect(waiting).rejects.toMatchObject({ code: "providerFailed" });
});

it("rejects at once after close until reset", async () => {
  const watch = new PicaAcpThreadWatch();
  const signal = new AbortController().signal;
  watch.close();
  await expect(watch.ended(signal)).rejects.toMatchObject({
    code: "providerFailed",
  });
  watch.reset();
  watch.observe(true);
  watch.observe(false);
  await expect(watch.ended(signal)).resolves.toBeUndefined();
});

it("rejects as cancelled when aborted while waiting", async () => {
  const watch = new PicaAcpThreadWatch();
  const controller = new AbortController();
  const waiting = watch.ended(controller.signal);
  controller.abort();
  await expect(waiting).rejects.toMatchObject({ code: "cancelled" });
});

it("rejects as cancelled when the signal is already aborted", async () => {
  const watch = new PicaAcpThreadWatch();
  await expect(watch.ended(AbortSignal.abort())).rejects.toMatchObject({
    code: "cancelled",
  });
});

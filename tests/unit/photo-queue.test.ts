import sharp from "sharp";
import { describe, expect, test } from "vitest";
import { MAX_WAITING_PHOTOS, PHOTO_QUEUE_FULL, PhotoError, photoQueueFull, processPhoto } from "@/modules/media/process";
import type { MediaStorage } from "@/modules/media/storage";

describe("photo processing queue", () => {
  test(`one photo at a time, at most ${MAX_WAITING_PHOTOS} waiting; the next is refused with the plain message`, async () => {
    const photo = await sharp({ create: { width: 1000, height: 800, channels: 3, background: "#204060" } })
      .jpeg()
      .toBuffer();
    // Storage that holds every save until the gate opens, so the first photo stays "being processed".
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    let saving = 0;
    let peak = 0;
    const storage: MediaStorage = {
      put: async () => {
        saving++;
        peak = Math.max(peak, saving);
        await gate;
        saving--;
      },
      get: async () => null,
      delete: async () => {},
    };
    const accepted = Array.from({ length: 1 + MAX_WAITING_PHOTOS }, (_, i) => processPhoto(photo, `test/q${i}`, storage));
    expect(photoQueueFull()).toBe(true);
    const refused = processPhoto(photo, "test/q-refused", storage);
    await expect(refused).rejects.toBeInstanceOf(PhotoError);
    await expect(refused).rejects.toThrow(PHOTO_QUEUE_FULL);
    open();
    const done = await Promise.all(accepted);
    expect(done.map((p) => p.width)).toEqual(Array(1 + MAX_WAITING_PHOTOS).fill(1000));
    expect(peak).toBe(1);
    expect(photoQueueFull()).toBe(false);
  });
});

import { expect, it } from "vitest";

import { chosenDelivery, mentionDelivery } from "./ConversationDeliveryIntents";

it("steers a mention unless the person chose to send after", () => {
  expect(mentionDelivery("after")).toBe("after");
  expect(mentionDelivery("steer")).toBe("steer");
  expect(mentionDelivery(undefined)).toBe("steer");
});

it("starts a task for a chosen agent unless the person chose", () => {
  expect(chosenDelivery(undefined)).toBe("task");
  expect(chosenDelivery("after")).toBe("after");
  expect(chosenDelivery("steer")).toBe("steer");
});

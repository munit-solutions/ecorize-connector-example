import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import packageJson from "../package.json" with { type: "json" };
import { readInventory, type Inventory } from "./inventory.ts";
import { simulatedDatabase } from "./test-helpers.ts";

const inventory = readInventory(simulatedDatabase("2025-01-02T00:00:00Z"));

// The JSON blocks of a README, each with the marker before it, like `request: PUT /connector/inventory`.
const jsonBlocks = (file: string) =>
  [
    ...readFileSync(new URL(`../${file}`, import.meta.url), "utf8").matchAll(
      /^<!-- (.+?) -->\n\n```json\n(.*?)^```$/gms,
    ),
  ].map(([, marker, json]) => ({
    marker,
    body: JSON.parse(json!) as unknown,
  }));

describe.each(["README.md", "README.de.md"])("%s", (file) => {
  const blocks = jsonBlocks(file);
  const shown = blocks.find(
    ({ marker }) => marker === "request: PUT /connector/inventory",
  )?.body as Inventory;

  it("shows a part of the example's inventory", () => {
    expect(shown.schema.groupKinds).toEqual(inventory.schema.groupKinds);
    for (const definition of shown.schema.deviceAttributes)
      expect(inventory.schema.deviceAttributes).toContainEqual(definition);
    for (const definition of shown.schema.channelAttributes)
      expect(inventory.schema.channelAttributes).toContainEqual(definition);
    for (const group of shown.groups)
      expect(inventory.groups).toContainEqual(group);
    // With only the attributes the README declares.
    const keys = shown.schema.deviceAttributes.map(({ key }) => key);
    for (const device of shown.devices) {
      const { attributes, ...rest } = inventory.devices.find(
        ({ id }) => id === device.id,
      )!;
      expect(device).toEqual({
        ...rest,
        attributes: Object.fromEntries(
          keys.map((key) => [key, attributes[key]]),
        ),
      });
    }
    for (const channel of shown.channels)
      expect(inventory.channels).toContainEqual(channel);
  });

  it("shows an inventory that is complete: it has everything it refers to", () => {
    const groupIds = [null, ...shown.groups.map(({ id }) => id)];
    const deviceIds = shown.devices.map(({ id }) => id);
    const channelKeys = shown.schema.channelAttributes.map(({ key }) => key);

    for (const { parentId } of shown.groups)
      expect(groupIds).toContain(parentId);
    for (const { groupId } of shown.devices)
      expect(groupIds).toContain(groupId);
    for (const { deviceId, attributes } of shown.channels) {
      expect(deviceIds).toContain(deviceId);
      expect(channelKeys).toEqual(
        expect.arrayContaining(Object.keys(attributes)),
      );
    }
  });

  it("shows a channel of every data origin", () => {
    expect(new Set(shown.channels.map(({ dataOrigin }) => dataOrigin))).toEqual(
      new Set(["measured", "estimated", "calculated"]),
    );
  });

  it("shows the heartbeat the example sends", () => {
    expect(
      blocks.find(
        ({ marker }) => marker === "request: POST /connector/heartbeat",
      )?.body,
    ).toMatchObject({
      software: { name: packageJson.name, version: packageJson.version },
    });
  });
});

it("has the same requests and answers in English and German", () => {
  expect(jsonBlocks("README.de.md")).toEqual(jsonBlocks("README.md"));
});

import { describe, expect, it } from "vitest";
import { pushInventory, readInventory, refreshInventory } from "./inventory.ts";
import { fakeEcorize, simulatedDatabase, testLog } from "./test-helpers.ts";

const database = simulatedDatabase("2025-01-02T00:00:00Z");
const inventory = readInventory(database);
const ecorize = {
  url: "https://example.com",
  apiKey: "key",
  signal: new AbortController().signal,
};

const depth = (groupId: string | null): number =>
  groupId === null
    ? 0
    : 1 + depth(inventory.groups.find(({ id }) => id === groupId)!.parentId);

describe("the inventory", () => {
  it("has unique ids that refer to what exists", () => {
    const groupIds = inventory.groups.map(({ id }) => id);
    const deviceIds = inventory.devices.map(({ id }) => id);
    const channelKeys = inventory.channels.map(({ deviceId, id }) =>
      JSON.stringify([deviceId, id]),
    );

    expect(new Set(groupIds).size).toBe(groupIds.length);
    expect(new Set(deviceIds).size).toBe(deviceIds.length);
    expect(new Set(channelKeys).size).toBe(channelKeys.length);
    for (const { parentId } of inventory.groups)
      expect(parentId === null || groupIds.includes(parentId)).toBe(true);
    for (const { groupId } of inventory.devices)
      expect(groupId === null || groupIds.includes(groupId)).toBe(true);
    for (const { deviceId } of inventory.channels)
      expect(deviceIds).toContain(deviceId);
  });

  it("uses the keys of the meter database as ids", () => {
    expect(inventory.devices.map(({ id }) => id)).toContain("1LGZ0071234561");
    expect(inventory.channels).toContainEqual(
      expect.objectContaining({ deviceId: "1LGZ0071234561", id: "1-0:1.8.0" }),
    );
  });

  it("nests groups to different depths, with and without a kind", () => {
    const depths = new Set(inventory.groups.map(({ id }) => depth(id)));
    const kinds = Object.keys(inventory.schema.groupKinds);

    expect(depths).toEqual(new Set([1, 2, 3]));
    expect(new Set(inventory.groups.map(({ kind }) => kind))).toEqual(
      new Set([...kinds, undefined]),
    );
    for (const { label } of Object.values(inventory.schema.groupKinds))
      expect(Object.keys(label)).toEqual(["en", "de"]);
  });

  it("has devices at the top level, under a site and deeper", () => {
    const depths = new Set(
      inventory.devices.map(({ groupId }) => depth(groupId)),
    );

    expect(depths).toEqual(new Set([0, 1, 2, 3]));
  });

  it("declares every attribute, of every type, and its values fit it", () => {
    const { deviceAttributes, channelAttributes } = inventory.schema;
    const fits = {
      string: (value: unknown) => typeof value === "string",
      number: (value: unknown) => typeof value === "number",
      boolean: (value: unknown) => typeof value === "boolean",
      date: (value: unknown) =>
        typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value),
      datetime: (value: unknown) =>
        typeof value === "string" &&
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(
          value,
        ),
      duration: (value: unknown) => typeof value === "number" && value >= 0,
    };

    expect(new Set(deviceAttributes.map(({ type }) => type))).toEqual(
      new Set(Object.keys(fits)),
    );
    expect(deviceAttributes.some(({ unit }) => unit !== undefined)).toBe(true);
    const problems = (
      [
        [inventory.devices, deviceAttributes],
        [inventory.channels, channelAttributes],
      ] as const
    ).flatMap(([items, definitions]) =>
      items.flatMap(({ attributes }) =>
        Object.entries(attributes).flatMap(([key, value]) => {
          const definition = definitions.find(
            (candidate) => candidate.key === key,
          );
          if (!definition) return [`${key} isn't declared`];
          return value === null || fits[definition.type](value)
            ? []
            : [`${key}: ${String(value)} isn't a ${definition.type}`];
        }),
      ),
    );

    expect(problems).toEqual([]);
    for (const { label } of [...deviceAttributes, ...channelAttributes])
      expect(Object.keys(label)).toEqual(["en", "de"]);
  });

  it("has channels that fix their temporal type, and channels that leave it to the user", () => {
    const temporalTypes = new Set(
      inventory.channels.map(({ temporalType }) => temporalType),
    );

    expect(temporalTypes).toEqual(new Set(["point", "interval", undefined]));
    expect(
      inventory.channels.find(({ name }) => name.startsWith("Außentemperatur")),
    ).not.toHaveProperty("temporalType");
  });

  it("has channels of every data origin, and one that doesn't tell it", () => {
    const origin = (deviceId: string, id: string) =>
      inventory.channels.find(
        (channel) => channel.deviceId === deviceId && channel.id === id,
      )?.dataOrigin;

    expect(
      new Set(inventory.channels.map(({ dataOrigin }) => dataOrigin)),
    ).toEqual(new Set(["measured", "estimated", "calculated", undefined]));
    expect(origin("VZ-AB-01", "SCHAETZWERT")).toBe("estimated");
    expect(origin("7ELS0004418093", "WAERMEMENGE")).toBe("calculated");
    expect(
      inventory.channels.find(({ id }) => id === "GUT"),
    ).not.toHaveProperty("dataOrigin");
  });

  it("expects new values of a channel every reading interval of its meter", () => {
    const cadence = (deviceId: string) =>
      inventory.channels.find((channel) => channel.deviceId === deviceId)
        ?.cadenceSeconds;

    expect(cadence("1LGZ0071234561")).toBe(900);
    expect(cadence("WST-01")).toBe(3600);
    expect(cadence("7ELS0004418093")).toBe(86_400);
  });

  it("has channels with and without a unit", () => {
    const units = new Set(inventory.channels.map(({ unit }) => unit));

    expect(units).toEqual(
      new Set(["kWh", "kW", "m³", "°C", "Nm³", "Nm³/h", "Stk", undefined]),
    );
  });
});

describe("refreshing the inventory", () => {
  it("pushes the inventory", async () => {
    const requests = fakeEcorize();

    await expect(
      refreshInventory(ecorize, database, { status: "ok" }, testLog().log),
    ).resolves.toBe(true);

    expect(requests).toEqual([
      {
        method: "PUT",
        path: "/api/v1/connector/inventory",
        authorization: "Bearer key",
        body: JSON.parse(JSON.stringify(inventory)) as unknown,
      },
    ]);
  });

  it("reports why the meter database can't be read", async () => {
    const requests = fakeEcorize();

    await expect(
      refreshInventory(
        ecorize,
        undefined,
        {
          status: "error_connection_failed",
          message: "The meter database ./meters.db can't be opened",
        },
        testLog().log,
      ),
    ).resolves.toBe(false);

    expect(requests).toEqual([
      expect.objectContaining({
        method: "POST",
        path: "/api/v1/connector/inventory/errors",
        body: {
          status: "error_connection_failed",
          message: "The meter database ./meters.db can't be opened",
        },
      }),
    ]);
  });

  it("reports that ecorize refused the inventory", async () => {
    const requests = fakeEcorize(({ method }) =>
      method === "PUT"
        ? {
            status: 400,
            body: {
              code: "INVALID_REQUEST",
              message: "The request is invalid.",
              issues: [{ path: ["channels", 3, "unit"], message: "Too long." }],
            },
          }
        : undefined,
    );

    await expect(
      refreshInventory(ecorize, database, { status: "ok" }, testLog().log),
    ).resolves.toBe(false);
    expect(requests[1]).toEqual(
      expect.objectContaining({
        path: "/api/v1/connector/inventory/errors",
        body: {
          status: "error_other",
          message:
            "ecorize refused the inventory: PUT /connector/inventory answered 400: The request is invalid. channels.3.unit: Too long.",
        },
      }),
    );
  });
});

describe("checking the inventory with a dry run", () => {
  it("asks ecorize to check the inventory without storing it", async () => {
    const requests = fakeEcorize(() => ({
      body: {
        connectorId: "c",
        stored: false,
        groups: 7,
        devices: 12,
        channels: 22,
      },
    }));

    await expect(
      pushInventory(ecorize, inventory, { dryRun: true }),
    ).resolves.toEqual({
      connectorId: "c",
      stored: false,
      groups: 7,
      devices: 12,
      channels: 22,
    });
    expect(requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "PUT /api/v1/connector/inventory?dryRun=true",
    ]);
  });
});

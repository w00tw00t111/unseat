import { describe, expect, it } from "vitest";
import { buildCustomFieldSchema, buildCustomValuesSchema, formatFieldValue, missingRequiredToResolve, type FieldDefForSchema } from "./schema";
import { slugifyFieldKey, uniqueFieldKey } from "./slug";

const device: FieldDefForSchema = {
  key: "device_type",
  label: "Device type",
  type: "dropdown",
  options: [
    { value: "laptop", label: "Laptop" },
    { value: "phone", label: "Phone" },
  ],
  requiredToResolve: true,
};
const apps: FieldDefForSchema = {
  key: "affected_apps",
  label: "Affected apps",
  type: "multiselect",
  options: [
    { value: "outlook", label: "Outlook" },
    { value: "teams", label: "Teams" },
  ],
};
const defs: FieldDefForSchema[] = [
  device,
  apps,
  { key: "asset_tag", label: "Asset tag", type: "text", options: [] },
  { key: "seats", label: "Seats", type: "number", options: [] },
  { key: "cost", label: "Cost", type: "decimal", options: [] },
  { key: "vip", label: "VIP", type: "checkbox", options: [] },
  { key: "due", label: "Due", type: "date", options: [] },
  { key: "link", label: "Link", type: "url", options: [] },
  { key: "owner", label: "Owner", type: "agent", options: [] },
  { key: "old", label: "Old", type: "text", options: [], archived: true },
];
const schema = buildCustomFieldSchema(defs);

describe("buildCustomFieldSchema", () => {
  it("accepts valid values of every type", () => {
    const value = {
      device_type: "laptop",
      affected_apps: ["outlook", "teams"],
      asset_tag: "ACME-0042",
      seats: 3,
      cost: 12.5,
      vip: true,
      due: "2026-12-24",
      link: "https://acme-robotics.example/kb/1",
      owner: "00000000-0000-4000-8000-000000000001",
    };
    expect(schema.parse(value)).toEqual(value);
  });

  it("allows a partial update and null to clear", () => {
    expect(schema.parse({ device_type: null })).toEqual({ device_type: null });
    expect(schema.parse({})).toEqual({});
  });

  it("rejects values outside a dropdown's options", () => {
    expect(schema.safeParse({ device_type: "toaster" }).success).toBe(false);
    expect(schema.safeParse({ affected_apps: ["outlook", "fax"] }).success).toBe(false);
    expect(schema.safeParse({ affected_apps: ["outlook", "outlook"] }).success).toBe(false);
  });

  it("rejects wrong types", () => {
    for (const bad of [
      { seats: 2.5 },
      { seats: "3" },
      { cost: Number.NaN },
      { vip: "yes" },
      { due: "24/12/2026" },
      { due: "2026-13-45" },
      { link: "javascript:alert(1)" },
      { owner: "kim" },
      { asset_tag: "" },
    ]) {
      expect(schema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("rejects unknown and archived keys", () => {
    expect(schema.safeParse({ nope: 1 }).success).toBe(false);
    expect(schema.safeParse({ old: "x" }).success).toBe(false);
  });
});

describe("missingRequiredToResolve", () => {
  it("lists empty required fields by label", () => {
    expect(missingRequiredToResolve(defs, {})).toEqual(["Device type"]);
    expect(missingRequiredToResolve(defs, { device_type: "phone" })).toEqual([]);
  });
});

describe("formatFieldValue", () => {
  it("shows labels, not stored values", () => {
    expect(formatFieldValue(device, "laptop")).toBe("Laptop");
    expect(formatFieldValue(apps, ["outlook", "teams"])).toBe("Outlook, Teams");
    expect(formatFieldValue({ key: "vip", label: "VIP", type: "checkbox", options: [] }, false)).toBe("No");
    expect(formatFieldValue(device, null)).toBe("");
  });
});

describe("field keys", () => {
  it("slugifies labels to the database key format", () => {
    expect(slugifyFieldKey("Affected app")).toBe("affected_app");
    expect(slugifyFieldKey("  Café / Device #2 ")).toBe("cafe_device_2");
    expect(slugifyFieldKey("2FA method")).toBe("f_2fa_method");
    expect(slugifyFieldKey("!!!")).toBe("field");
    for (const label of ["Affected app", "2FA", "Ünïcode"]) expect(slugifyFieldKey(label)).toMatch(/^[a-z][a-z0-9_]*$/);
  });

  it("adds a suffix when a key is taken", () => {
    expect(uniqueFieldKey("device", ["device", "device_2"])).toBe("device_3");
    expect(uniqueFieldKey("device", [])).toBe("device");
  });
});

describe("dependent dropdowns", () => {
  const make: FieldDefForSchema = {
    key: "make",
    label: "Make",
    type: "dropdown",
    options: [
      { value: "toyota", label: "Toyota" },
      { value: "tesla", label: "Tesla" },
    ],
  };
  const model: FieldDefForSchema = {
    key: "model",
    label: "Model",
    type: "dropdown",
    dependsOn: "make",
    requiredToResolve: true,
    options: [{ value: "corolla", label: "Corolla", parent: "toyota" }],
  };
  const chain = buildCustomValuesSchema([make, model]);

  it("accepts a child under its parent and a parent alone", () => {
    expect(chain.safeParse({ make: "toyota", model: "corolla" }).success).toBe(true);
    expect(chain.safeParse({ make: "tesla" }).success).toBe(true);
  });

  it("rejects a child without its parent or under another parent", () => {
    const orphan = chain.safeParse({ model: "corolla" });
    expect(orphan.success).toBe(false);
    expect(orphan.error?.issues[0]).toMatchObject({ path: ["model"], message: "Choose a Make first" });
    expect(chain.safeParse({ make: "tesla", model: "corolla" }).error?.issues[0].message).toBe("Corolla isn't a Model of Tesla");
  });

  it("only requires a child to resolve when its parent value has children", () => {
    expect(missingRequiredToResolve([make, model], { make: "toyota" })).toEqual(["Model"]);
    expect(missingRequiredToResolve([make, model], { make: "tesla" })).toEqual([]);
    expect(missingRequiredToResolve([make, model], {})).toEqual([]);
  });
});

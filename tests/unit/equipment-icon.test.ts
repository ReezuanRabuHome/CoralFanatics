import { test } from "vitest";
import assert from "node:assert/strict";
import { equipmentIconFor } from "../../src/lib/equipment-icon.ts";

test("pumps turn", () => {
  for (const n of ["Pumps", "Return pumps", "Wavemakers", "Wave makers", "Powerheads", "Flow"]) assert.equal(equipmentIconFor(n), "pump", n);
});

test("lights shine", () => {
  for (const n of ["Lighting", "LED lighting", "LEDs", "Lights", "Lamps"]) assert.equal(equipmentIconFor(n), "light", n);
});

test("filters bubble", () => {
  for (const n of ["Filtration", "Filters", "Skimmers", "Protein skimmer", "Reactors", "Filter media", "Sumps"]) {
    assert.equal(equipmentIconFor(n), "bubbles", n);
  }
});

test("additives drop", () => {
  for (const n of ["Additives", "Salt & Testing", "Salt", "Test kits", "Testing", "Dosing", "Dosers", "Supplements", "Balling", "Trace elements"]) {
    assert.equal(equipmentIconFor(n), "drop", n);
  }
});

test("anything else is the plain icon", () => {
  for (const n of ["Fragging", "Heaters", "Aquascaping", "", "Contests", "Ledges"]) assert.equal(equipmentIconFor(n), "generic", n);
});

test("case and order", () => {
  assert.equal(equipmentIconFor("PUMPS"), "pump");
  // A pump wins over its light ("Pump and lighting kits" reads as a pump first).
  assert.equal(equipmentIconFor("Pump and lighting kits"), "pump");
});

-- Owner controls (10 Dec 2026): a catalogue delete removes a never-ordered product's stock history with it. The delete
-- sets cf.catalogue_delete for its own transaction only (set_config(..., true)); everything else stays append-only.
CREATE OR REPLACE FUNCTION inventory_movement_append_only() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' AND (OLD."inventoryItemId" IS NULL OR current_setting('cf.catalogue_delete', true) = 'on') THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'inventory history is append-only';
END;
$$ LANGUAGE plpgsql;

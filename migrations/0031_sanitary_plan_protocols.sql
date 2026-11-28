-- Amplía el Plan de Vacunación a Plan Sanitario Automático:
-- 1) Tipo de protocolo (vacuna, desparasitación, vitamina, tratamiento preventivo)
-- 2) Categorías agrupadas: cerda_gestante (todas las cerdas) y general (todo el hato)
-- 3) Eventos base nuevos: pregnancy_confirmed (días desde confirmación de preñez) y service (días desde servicio/inseminación)
PRAGMA defer_foreign_keys = ON;

CREATE TABLE _mig0031_vaccine_occurrences AS SELECT * FROM vaccine_occurrences;

CREATE TABLE vaccine_rules_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_key TEXT NOT NULL,
  version INTEGER NOT NULL,
  vaccine_name TEXT NOT NULL,
  protocol_type TEXT NOT NULL DEFAULT 'vaccine' CHECK(protocol_type IN ('vaccine','deworming','vitamin','treatment')),
  target_category TEXT NOT NULL CHECK(target_category IN ('cerda_gestante','cerda_primeriza','cerda_multipara','verraco','lechon','reemplazo','general')),
  base_event TEXT NOT NULL CHECK(base_event IN ('pregnancy_confirmed','service','farrowing','semiannual','birth','age','manual')),
  offset_days INTEGER NOT NULL DEFAULT 0 CHECK(offset_days BETWEEN -3650 AND 3650),
  target_age_days INTEGER CHECK(target_age_days IS NULL OR target_age_days>=0),
  recurrence_days INTEGER CHECK(recurrence_days IS NULL OR recurrence_days>0),
  reference_date TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
  is_current INTEGER NOT NULL DEFAULT 1 CHECK(is_current IN (0,1)),
  effective_from TEXT NOT NULL,
  effective_to TEXT,
  created_by_user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  UNIQUE(rule_key,version)
);

INSERT INTO vaccine_rules_new (
  id, rule_key, version, vaccine_name, protocol_type, target_category, base_event,
  offset_days, target_age_days, recurrence_days, reference_date,
  is_active, is_current, effective_from, effective_to, created_by_user_id, created_at
)
SELECT
  id, rule_key, version, vaccine_name, 'vaccine', target_category, base_event,
  offset_days, target_age_days, recurrence_days, reference_date,
  is_active, is_current, effective_from, effective_to, created_by_user_id, created_at
FROM vaccine_rules ORDER BY id;

DROP TABLE vaccine_occurrences;
DROP TABLE vaccine_rules;
ALTER TABLE vaccine_rules_new RENAME TO vaccine_rules;

CREATE INDEX IF NOT EXISTS idx_vaccine_rules_active ON vaccine_rules(is_active,is_current,target_category,base_event);

CREATE TABLE vaccine_occurrences (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_key TEXT,
  rule_version_id INTEGER REFERENCES vaccine_rules(id),
  animal_id INTEGER NOT NULL REFERENCES animals(id),
  animal_code_snapshot TEXT NOT NULL,
  animal_type_snapshot TEXT NOT NULL,
  target_category_snapshot TEXT NOT NULL,
  source_event_type TEXT NOT NULL,
  source_event_id TEXT NOT NULL,
  source_date TEXT NOT NULL,
  occurrence_number INTEGER NOT NULL DEFAULT 1,
  vaccine_name_snapshot TEXT NOT NULL,
  protocol_type TEXT NOT NULL DEFAULT 'vaccine' CHECK(protocol_type IN ('vaccine','deworming','vitamin','treatment')),
  scheduled_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','applied','cancelled')),
  is_manual INTEGER NOT NULL DEFAULT 0 CHECK(is_manual IN (0,1)),
  applied_date TEXT,
  application_health_event_id INTEGER UNIQUE REFERENCES health_events(id),
  observations TEXT,
  created_by_user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(rule_key,animal_id,source_event_type,source_event_id,occurrence_number)
);

INSERT INTO vaccine_occurrences (
  id, rule_key, rule_version_id, animal_id, animal_code_snapshot, animal_type_snapshot,
  target_category_snapshot, source_event_type, source_event_id, source_date, occurrence_number,
  vaccine_name_snapshot, protocol_type, scheduled_date, status, is_manual, applied_date,
  application_health_event_id, observations, created_by_user_id, created_at, updated_at
)
SELECT
  id, rule_key, rule_version_id, animal_id, animal_code_snapshot, animal_type_snapshot,
  target_category_snapshot, source_event_type, source_event_id, source_date, occurrence_number,
  vaccine_name_snapshot, 'vaccine', scheduled_date, status, is_manual, applied_date,
  application_health_event_id, observations, created_by_user_id, created_at, updated_at
FROM _mig0031_vaccine_occurrences ORDER BY id;

DROP TABLE _mig0031_vaccine_occurrences;

CREATE INDEX IF NOT EXISTS idx_vaccine_occurrences_agenda ON vaccine_occurrences(scheduled_date,status,animal_id);
CREATE INDEX IF NOT EXISTS idx_vaccine_occurrences_rule ON vaccine_occurrences(rule_key,animal_id,status);

PRAGMA defer_foreign_keys = OFF;

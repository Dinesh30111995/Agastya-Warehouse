-- =====================================================================
--  MST_AUDITS  —  structured audit table
--  Target: MySQL 8.0.42 (InnoDB, utf8mb4_0900_ai_ci)
--
--  Drop and recreate. Everything currently in the table is lost, so only
--  run this while it holds sample data.
--
--  Changes from the previous definition:
--    1. ACTION is constrained to four values instead of free varchar(30).
--       'restore' is added: IS_DELETED 1 -> 0 is a real transition in this
--       schema (MST_VEHICLE_AUDIT alone has 367 of them) and without the
--       verb those events are indistinguishable from a plain update.
--    2. CHANGES must be a JSON object, not an array, string or null.
--    3. An index on (ACTION, CREATED_ON) for the action filter.
--  Everything else is unchanged, so the reporting app needs no edits.
-- =====================================================================

DROP TABLE IF EXISTS `MST_AUDITS`;

CREATE TABLE `MST_AUDITS` (
  `ID`              bigint unsigned NOT NULL AUTO_INCREMENT,

  -- What was changed ---------------------------------------------------
  -- Display label for the entity, e.g. 'Vehicle Log'. The reporting app
  -- resolves it to a real table by name, and also uses this table's own
  -- name when it follows the <TABLE>_AUDITS convention.
  `AUDITABLE_TYPE`  varchar(50)     NOT NULL,
  `AUDITABLE_ID`    bigint          NOT NULL,
  -- Human name for that specific row, e.g. 'Vehicle Log - 2019-01-17'.
  `AUDITABLE_LABEL` varchar(255)        NULL DEFAULT NULL,

  -- What happened -------------------------------------------------------
  -- Constrained on purpose. As free text, 'created', 'creat' or a value
  -- with a stray space becomes a silent extra category that looks
  -- identical on screen but counts separately.
  `ACTION`          ENUM('create','update','delete','restore') NOT NULL,

  -- Who did it ----------------------------------------------------------
  -- Name and email are snapshots taken at the time of the change, so the
  -- record still reads correctly after the user is renamed or removed.
  -- No foreign key for the same reason.
  `USER_ID`         bigint              NULL DEFAULT NULL,
  `USER_NAME`       varchar(150)        NULL DEFAULT NULL,
  `USER_EMAIL`      varchar(255)        NULL DEFAULT NULL,

  -- The change itself ---------------------------------------------------
  -- { "<COLUMN>": { "old": <scalar|null>, "new": <scalar|null>,
  --                 "label": "<human name>",
  --                 "old_display": "<caption>",      -- FK/coded fields only
  --                 "new_display": "<caption>" } }
  --
  -- `old` and `new` are the audited fact. The `_display` captions are
  -- written once and never re-resolved, so they may disagree with the
  -- referenced row later; treat them as supporting context only.
  `CHANGES`         json            NOT NULL,

  -- Where from ----------------------------------------------------------
  -- 45 characters holds an IPv6 address with an IPv4-mapped suffix.
  `IP_ADDRESS`      varchar(45)         NULL DEFAULT NULL,

  -- When ----------------------------------------------------------------
  `CREATED_ON`      datetime(6)     NOT NULL DEFAULT CURRENT_TIMESTAMP(6),

  PRIMARY KEY (`ID`),

  -- History of one record: the most common lookup.
  KEY `IDX_AUDIT_TARGET`  (`AUDITABLE_TYPE`, `AUDITABLE_ID`),
  -- Everything one person did.
  KEY `IDX_AUDIT_USER`    (`USER_ID`),
  -- What happened in a time window.
  KEY `IDX_AUDIT_CREATED` (`CREATED_ON`),
  -- Action filter, newest first, without reading the table.
  KEY `IDX_AUDIT_ACTION`  (`ACTION`, `CREATED_ON`),

  -- Rejects an array, a bare string or JSON null, all of which would
  -- otherwise be stored and then have to be shown as unreadable.
  CONSTRAINT `CHK_AUDIT_CHANGES_OBJECT`
    CHECK (JSON_TYPE(`CHANGES`) = 'OBJECT')

) ENGINE=InnoDB
  DEFAULT CHARSET=utf8mb4
  COLLATE=utf8mb4_0900_ai_ci
  COMMENT='Structured audit trail: explicit action, actor and field-level diff';


-- =====================================================================
--  Sample rows — the same three as before, so the Audit page has
--  something to render. Delete this section if you do not want them.
--
--  Note: the display captions and user names below do not match the real
--  rows they reference (DRIVER_ID 962 is 'Bokkena venkatesh', not
--  'Murugan S'; PROGRAM_ID 232 is 'uwh-qualcomm-msl-2'). They are kept
--  as-is only to preserve the original example.
-- =====================================================================

INSERT INTO `MST_AUDITS`
  (`AUDITABLE_TYPE`, `AUDITABLE_ID`, `AUDITABLE_LABEL`, `ACTION`,
   `USER_ID`, `USER_NAME`, `USER_EMAIL`, `IP_ADDRESS`, `CREATED_ON`, `CHANGES`)
VALUES
-- 1. create
('Vehicle Log', 3, 'Vehicle Log - 2019-01-17', 'create',
 510, 'Ramesh Kumar', 'ramesh.kumar@example.com', '192.168.1.10',
 '2019-01-17 18:08:45.000000',
 JSON_OBJECT(
   'DATE',              JSON_OBJECT('old', NULL, 'new', '2019-01-17', 'label', 'Date'),
   'VEHICLE_ID',        JSON_OBJECT('old', NULL, 'new', 340, 'label', 'Vehicle',
                                    'old_display', NULL, 'new_display', 'TN-58-AB-1234'),
   'DRIVER_ID',         JSON_OBJECT('old', NULL, 'new', 962, 'label', 'Driver',
                                    'old_display', NULL, 'new_display', 'Murugan S'),
   'INSTRUCTOR_ID',     JSON_OBJECT('old', NULL, 'new', 510, 'label', 'Instructor',
                                    'old_display', NULL, 'new_display', 'Ramesh Kumar'),
   'PROGRAM_ID',        JSON_OBJECT('old', NULL, 'new', 232, 'label', 'Program',
                                    'old_display', NULL, 'new_display', 'Science on Wheels'),
   'VEHICLE_USED_FLAG', JSON_OBJECT('old', NULL, 'new', 1, 'label', 'Vehicle Used',
                                    'old_display', NULL, 'new_display', 'Yes')
 )),

-- 2. update
('Vehicle Log', 3, 'Vehicle Log - 2019-01-17', 'update',
 101, 'Priya Sharma', 'priya.sharma@example.com', '192.168.1.25',
 '2019-01-18 10:15:30.000000',
 JSON_OBJECT(
   'VEHICLE_USED_FLAG',       JSON_OBJECT('old', 1, 'new', 0, 'label', 'Vehicle Used',
                                          'old_display', 'Yes', 'new_display', 'No'),
   'VEHICLE_NOT_USED_REASON', JSON_OBJECT('old', NULL, 'new', 'Vehicle under maintenance',
                                          'label', 'Not Used Reason'),
   'OPEN_READING',            JSON_OBJECT('old', NULL, 'new', 45210, 'label', 'Opening Reading')
 )),

-- 3. delete (soft: IS_DELETED 0 -> 1, with the whole row mirrored into `old`)
('Vehicle Log', 3, 'Vehicle Log - 2019-01-17', 'delete',
 101, 'Priya Sharma', 'priya.sharma@example.com', '192.168.1.25',
 '2019-01-19 09:00:00.000000',
 JSON_OBJECT(
   'IS_DELETED',              JSON_OBJECT('old', 0, 'new', 1, 'label', 'Deleted',
                                          'old_display', 'No', 'new_display', 'Yes'),
   'DATE',                    JSON_OBJECT('old', '2019-01-17', 'new', NULL, 'label', 'Date'),
   'VEHICLE_ID',              JSON_OBJECT('old', 340, 'new', NULL, 'label', 'Vehicle',
                                          'old_display', 'TN-58-AB-1234', 'new_display', NULL),
   'DRIVER_ID',               JSON_OBJECT('old', 962, 'new', NULL, 'label', 'Driver',
                                          'old_display', 'Murugan S', 'new_display', NULL),
   'INSTRUCTOR_ID',           JSON_OBJECT('old', 510, 'new', NULL, 'label', 'Instructor',
                                          'old_display', 'Ramesh Kumar', 'new_display', NULL),
   'PROGRAM_ID',              JSON_OBJECT('old', 232, 'new', NULL, 'label', 'Program',
                                          'old_display', 'Science on Wheels', 'new_display', NULL),
   'OPEN_READING',            JSON_OBJECT('old', 45210, 'new', NULL, 'label', 'Opening Reading'),
   'VEHICLE_USED_FLAG',       JSON_OBJECT('old', 0, 'new', NULL, 'label', 'Vehicle Used',
                                          'old_display', 'No', 'new_display', NULL),
   'VEHICLE_NOT_USED_REASON', JSON_OBJECT('old', 'Vehicle under maintenance', 'new', NULL,
                                          'label', 'Not Used Reason')
 )),

-- 4. restore (the verb that was missing: IS_DELETED 1 -> 0)
('Vehicle Log', 3, 'Vehicle Log - 2019-01-17', 'restore',
 510, 'Ramesh Kumar', 'ramesh.kumar@example.com', '192.168.1.10',
 '2019-01-21 11:30:00.000000',
 JSON_OBJECT(
   'IS_DELETED', JSON_OBJECT('old', 1, 'new', 0, 'label', 'Deleted',
                             'old_display', 'Yes', 'new_display', 'No')
 ));


-- =====================================================================
--  Checks
-- =====================================================================

-- All four verbs present, and the allowed list is self-documenting.
SELECT `ACTION`, COUNT(*) AS rows_ FROM `MST_AUDITS` GROUP BY `ACTION`;

-- Proves the constraints bite. Each of these should FAIL:
--   INSERT ... (`ACTION`) VALUES ('creat');        -- Data truncated for column 'ACTION'
--   INSERT ... (`ACTION`) VALUES ('created');      -- Data truncated for column 'ACTION'
--   INSERT ... (`CHANGES`) VALUES ('[1,2]');       -- CHK_AUDIT_CHANGES_OBJECT violated
--   INSERT ... (`CHANGES`) VALUES ('"text"');      -- CHK_AUDIT_CHANGES_OBJECT violated

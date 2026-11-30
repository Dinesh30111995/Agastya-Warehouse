-- =====================================================================
--  Create the 'Warehouse Admin' role and one user holding it.
--
--  Run as a writing account. The reporting application only ever reads,
--  so it will never execute this.
--
--  Constraints that shaped these statements (all checked against the live
--  schema, not assumed):
--    * MST_ROLE.CODE      has a UNIQUE index  -> the code must be new
--    * MST_USER.CODE      has a UNIQUE index  -> the code must be new (NULL ok)
--    * MST_USER.ROLE_ID   FK -> MST_ROLE.ID
--    * MST_USER.REGION_ID FK -> MST_REGION.ID  (NULL allowed)
--    * MST_USER.AREA_ID   FK -> MST_AREA.ID    (NULL allowed)
--    * NOT NULL with no default, so all four must be supplied:
--        NAME, ROLE_ID, HAS_B_ED_DEGREE, HAS_D_ED_DEGREE
--    * MST_USER.EMAIL has NO unique index. 66 addresses already repeat.
--      Keep this one unique or sign-in becomes ambiguous (see note 3).
--
--  Wrapped in a transaction so a failure on the second statement does not
--  leave an orphan role behind.
-- =====================================================================

START TRANSACTION;

-- ---------------------------------------------------------------------
--  1. The role
-- ---------------------------------------------------------------------
-- ID is AUTO_INCREMENT (next value 20), so it is not supplied.
-- IFLG = 0 and IS_DELETED = 0 match every other active role.
-- CREATED_BY = 1 is the 'Admin' account; change it to whoever is doing this.
INSERT INTO `MST_ROLE` (`NAME`, `CODE`, `IFLG`, `IS_DELETED`, `CREATED_BY`, `CREATED_ON`)
VALUES ('Warehouse Admin', 'WAREHOUSEADMIN', 0, 0, 1, NOW());

-- ---------------------------------------------------------------------
--  2. The user
-- ---------------------------------------------------------------------
-- ROLE_ID is looked up by CODE rather than hard-coded, so this works
-- whatever ID the insert above received.
--
-- REGION_ID / AREA_ID: any combination is accepted by the schema, and the
-- application does not currently filter anything by them (there is no
-- authorisation layer yet). Both may also be NULL. The pairing below is a
-- real one - area 1 belongs to region 9 - because mismatched pairs are
-- permitted by the foreign keys but are nonsense to a human reader.
--
-- Replace the four values marked CHANGE ME.
INSERT INTO `MST_USER` (
  `NAME`, `CODE`, `EMAIL`, `PASS`,
  `ROLE_ID`,
  `REGION_ID`, `AREA_ID`,
  `IFLG`, `IS_DELETED`,
  `HAS_B_ED_DEGREE`, `HAS_D_ED_DEGREE`,
  `JOINING_DATE`, `CREATED_BY`, `CREATED_ON`
) VALUES (
  'Warehouse Admin',                  -- CHANGE ME: display name
  'WHADMIN01',                        -- CHANGE ME: unique code, or NULL
  'warehouse.admin@agastya.org',      -- CHANGE ME: must be unique, see note 3
  'Wh!2025$Agastya',                  -- CHANGE ME: see note 1 - PLAINTEXT
  (SELECT `ID` FROM `MST_ROLE` WHERE `CODE` = 'WAREHOUSEADMIN'),
  9,                                  -- REGION_ID: TAMIL NADU   (NULL allowed)
  1,                                  -- AREA_ID:   area 1, in region 9
  0,                                  -- IFLG: 0 everywhere, carries no meaning
  0,                                  -- IS_DELETED: 0 = active, required to log in
  0, 0,                               -- HAS_B_ED_DEGREE / HAS_D_ED_DEGREE: NOT NULL, no default
  CURDATE(), 1, NOW()
);

COMMIT;


-- =====================================================================
--  Verify
-- =====================================================================

-- The role.
SELECT `ID`, `NAME`, `CODE`, `IS_DELETED` FROM `MST_ROLE`
 WHERE `CODE` = 'WAREHOUSEADMIN';

-- The user, joined exactly as src/auth/userRepository.js joins it.
SELECT u.`ID`, u.`NAME`, u.`EMAIL`, r.`NAME` AS ROLE, r.`CODE` AS ROLE_CODE,
       reg.`NAME` AS REGION, ar.`NAME` AS AREA, u.`IS_DELETED`
  FROM `MST_USER` u
  LEFT JOIN `MST_ROLE`   r   ON r.`ID`   = u.`ROLE_ID`
  LEFT JOIN `MST_REGION` reg ON reg.`ID` = u.`REGION_ID`
  LEFT JOIN `MST_AREA`   ar  ON ar.`ID`  = u.`AREA_ID`
 WHERE u.`CODE` = 'WHADMIN01';

-- Can this row actually sign in? Must return exactly 1.
-- These are the three conditions in userRepository.js: not soft deleted,
-- has an email, has a password.
SELECT COUNT(*) AS can_sign_in
  FROM `MST_USER` u
 WHERE COALESCE(u.`IS_DELETED`, 0) = 0
   AND u.`EMAIL` IS NOT NULL AND TRIM(u.`EMAIL`) <> ''
   AND u.`PASS`  IS NOT NULL AND u.`PASS`  <> ''
   AND LOWER(TRIM(u.`EMAIL`)) = 'warehouse.admin@agastya.org';


-- =====================================================================
--  Notes
-- =====================================================================
--
--  1. THE PASSWORD IS STORED IN PLAINTEXT, AND IT HAS TO BE.
--
--     MST_USER.PASS is varchar(50). The application already supports
--     scrypt hashes - src/auth/credentials.js detects them by their
--     'scrypt$' prefix and src/auth/passwords.js verifies them - but a
--     hash from that implementation is 130 characters:
--
--       scrypt$32768$8$1$<24-char salt>$<88-char key>
--
--     It does not fit in 50 characters, so the column silently truncates
--     it and the account can never sign in. This is why every one of the
--     3,674 existing rows is plaintext.
--
--     To store a hashed password instead, widen the column first:
--
--       ALTER TABLE `MST_USER` MODIFY `PASS` varchar(255) NULL;
--
--     then generate a hash and insert that as PASS:
--
--       node -e "require('./src/auth/passwords').hashPassword('YourPassword').then(console.log)"
--
--     Nothing else needs to change: the format detector handles hashed and
--     plaintext rows side by side, so existing accounts keep working.
--     Widening a column is a schema change, so it needs the client's
--     agreement - but it is the single highest-value one available here.
--
--  2. Choose a password nobody else has. 3,438 of 3,674 accounts share one
--     value and there are only 104 distinct passwords in the table, so a
--     reused password is effectively public.
--
--  3. EMAIL has no unique index. When several active rows share an address,
--     sign-in resolves to the LOWEST ID whose password matches - so a
--     duplicate could silently hand this role's session to an older,
--     unrelated account. Verified before writing this file: no row
--     currently uses warehouse.admin@agastya.org.
--
--  4. The role grants nothing yet. There is no authorisation layer: every
--     signed-in user can reach every endpoint, including the volunteer
--     export with contact details. ROLE_CODE is available on req.user and
--     is the right place to enforce from (see DEVELOPER-GUIDE.md §15.7).
--     Creating the role is a prerequisite for that work, not a substitute.
--
--  5. REGION_ID and AREA_ID are not validated against each other by the
--     schema - area 1 sits in region 9, but nothing stops you pairing area
--     1 with region 6. Nothing in the application reads them yet either.
--     Pick a pair that makes sense to whoever reads the user list next.
--
--  To undo, in this order (the FK blocks deleting the role first):
--       DELETE FROM `MST_USER` WHERE `CODE` = 'WHADMIN01';
--       DELETE FROM `MST_ROLE` WHERE `CODE` = 'WAREHOUSEADMIN';
-- =====================================================================

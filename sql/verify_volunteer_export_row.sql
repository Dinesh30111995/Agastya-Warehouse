-- =====================================================================
--  Reproduce one volunteer's row from the Excel export, to confirm it.
--
--  Mirrors src/services/volunteerExport.js exactly: the same two derived
--  tables, the same plausibility rule, the same column order. If a number
--  here disagrees with the spreadsheet, the export logic has drifted.
--
--  Change the ID on the last line to check a different volunteer.
--  Read-only: SELECT only.
-- =====================================================================

SELECT
  v.ID                                                       AS `Volunteer ID`,
  v.IV_ID                                                    AS `IV ID`,
  v.NAME                                                     AS `Name`,
  CASE v.GENDER WHEN 'F' THEN 'Female' WHEN 'M' THEN 'Male'
                WHEN 'O' THEN 'Other'  ELSE NULLIF(v.GENDER,'') END AS `Gender`,
  -- Age is computed from DOB at run time, so it increases over time. A row
  -- exported last year can legitimately show one year less than this query.
  CASE WHEN v.DOB IS NOT NULL AND v.DOB > '1900-01-01'
       THEN TIMESTAMPDIFF(YEAR, v.DOB, CURDATE()) END        AS `Age`,
  occ.NAME                                                   AS `Occupation`,
  NULLIF(v.CURRENT_EDUCATION, '')                            AS `Current education`,
  NULLIF(v.MOST_RECENT_GRADUATION, '')                       AS `Most recent graduation`,
  NULLIF(v.ORGANIZATION, '')                                 AS `Organisation`,
  NULLIF(TRIM(CONCAT_WS(', ', NULLIF(v.LANGUAGE_1, ''),
                              NULLIF(v.LANGUAGE_2, ''),
                              NULLIF(v.LANGUAGE_3, ''))), '') AS `Languages`,

  -- Contact columns: only present in the export when ?contact=include.
  NULLIF(TRIM(v.EMAIL), '')                                  AS `Email`,
  NULLIF(TRIM(v.MOBILE), '')                                 AS `Mobile`,

  COALESCE(asg.assignments, 0)                               AS `Assignments`,
  asg.statuses                                               AS `Assignment statuses`,
  asg.first_start                                            AS `First start date`,
  asg.last_end                                               AS `Last end date`,
  COALESCE(asg.schools, 0)                                   AS `Schools`,
  asg.subjects                                               AS `Subjects`,

  COALESCE(rep.reports, 0)                                   AS `Reports sent`,
  COALESCE(rep.answered, 0)                                  AS `Reports answered`,
  CASE WHEN COALESCE(rep.reports, 0) > 0
       THEN rep.answered / rep.reports END                   AS `Response rate`,
  COALESCE(rep.verified, 0)                                  AS `Reports verified`,
  COALESCE(rep.excluded, 0)                                  AS `Reports excluded`,

  COALESCE(rep.boys, 0)                                      AS `Boys`,
  COALESCE(rep.girls, 0)                                     AS `Girls`,
  COALESCE(rep.boys, 0) + COALESCE(rep.girls, 0)             AS `Students total`,
  COALESCE(rep.adults, 0)                                    AS `Adults`,
  COALESCE(rep.sessions, 0)                                  AS `Sessions`,
  COALESCE(rep.hours, 0)                                     AS `Session hours`,
  COALESCE(rep.exposure, 0)                                  AS `Exposure`,
  rep.first_week                                             AS `First report week`,
  rep.last_week                                              AS `Last report week`

FROM MST_VOLUNTEER v
LEFT JOIN MST_VOLUNTEER_OCCUPATION_TYPES occ ON occ.ID = v.OCCUPATION_ID

-- Assignments collapsed to one row per volunteer.
LEFT JOIN (
  SELECT a.VOLUNTEER_ID AS vid,
         COUNT(*) AS assignments,
         GROUP_CONCAT(DISTINCT st.NAME ORDER BY st.ORDER_NO SEPARATOR ', ') AS statuses,
         MIN(a.START_DATE) AS first_start,
         MAX(a.END_DATE)   AS last_end,
         COUNT(DISTINCT a.SCHOOL_ID) AS schools,
         GROUP_CONCAT(DISTINCT sub.NAME ORDER BY sub.NAME SEPARATOR ', ') AS subjects
    FROM TXN_VOLUNTEER_ASSIGNMENT a
    LEFT JOIN MST_VOLUNTEER_ASSIGNMENT_STATUS st  ON st.ID  = a.STATUS_ID
    LEFT JOIN MST_SUBJECT                     sub ON sub.ID = a.SUBJECT_ID
   GROUP BY a.VOLUNTEER_ID
) asg ON asg.vid = v.ID

-- Weekly reports collapsed to one row per volunteer. Reached through the
-- assignment, because TXN_VOLUNTEER_PERIODIC_DATA holds no VOLUNTEER_ID.
LEFT JOIN (
  SELECT a.VOLUNTEER_ID AS vid,
         COUNT(*) AS reports,
         SUM(p.RESPONSE_STATUS = 1     AND plaus.ok) AS answered,
         SUM(p.VERIFICATION_STATUS = 1 AND plaus.ok) AS verified,
         SUM(NOT plaus.ok)                           AS excluded,
         SUM(CASE WHEN p.RESPONSE_STATUS = 1 AND plaus.ok
                  THEN COALESCE(p.BOYS, 0) ELSE 0 END)  AS boys,
         SUM(CASE WHEN p.RESPONSE_STATUS = 1 AND plaus.ok
                  THEN COALESCE(p.GIRLS, 0) ELSE 0 END) AS girls,
         SUM(CASE WHEN p.RESPONSE_STATUS = 1 AND plaus.ok
                  THEN COALESCE(p.MENS, 0) + COALESCE(p.WOMENS, 0) ELSE 0 END) AS adults,
         SUM(CASE WHEN p.RESPONSE_STATUS = 1 AND plaus.ok
                  THEN COALESCE(p.NO_OF_SESSIONS, 0) ELSE 0 END) AS sessions,
         SUM(CASE WHEN p.RESPONSE_STATUS = 1 AND plaus.ok
                  THEN COALESCE(p.SESSION_HOURS, 0) ELSE 0 END)  AS hours,
         SUM(CASE WHEN p.RESPONSE_STATUS = 1 AND plaus.ok
                  THEN COALESCE(p.EXPOSURE, 0) ELSE 0 END)       AS exposure,
         MIN(p.WEEK_END_DATE) AS first_week,
         MAX(p.WEEK_END_DATE) AS last_week
    FROM TXN_VOLUNTEER_PERIODIC_DATA p
    JOIN TXN_VOLUNTEER_ASSIGNMENT a ON a.ID = p.VOLUNTEER_ASSIGNMENT_ID
    -- The plausibility rule, once, so it cannot drift between the columns.
    JOIN LATERAL (
      SELECT (COALESCE(p.BOYS,0) + COALESCE(p.GIRLS,0) <= 1000
          AND COALESCE(p.MENS,0)           <= 1000
          AND COALESCE(p.WOMENS,0)         <= 1000
          AND COALESCE(p.SESSION_HOURS,0)  <= 168
          AND COALESCE(p.NO_OF_SESSIONS,0) <= 168) AS ok
    ) plaus ON TRUE
   GROUP BY a.VOLUNTEER_ID
) rep ON rep.vid = v.ID

WHERE v.ID = 52791;

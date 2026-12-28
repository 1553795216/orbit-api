// Shared by SQLite checks, PostgreSQL checks and pre-commit migration validation.
export const discrepancies=`
  SELECT * FROM (
    SELECT 'account' kind,id,balance actual,
      coalesce((SELECT sum(amount) FROM credits WHERE uid=a.id),0)
      -coalesce((SELECT sum(bill) FROM calls WHERE uid=a.id),0) expected
      FROM accounts a
    UNION ALL
    SELECT 'key', id,spent,coalesce((SELECT sum(bill) FROM calls WHERE kid=k.id),0)
      FROM keys k
  ) balances WHERE actual IS NULL OR actual<>expected`
export const outstanding="SELECT state,count(*) records,sum(hold) AS \"nanoCNY\" FROM calls WHERE hold>0 GROUP BY state"

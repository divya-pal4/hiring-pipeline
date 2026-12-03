// Validates req.body with a Zod schema; replaces it with the parsed (trimmed, typed) result.
export function validateBody(schema) {
  return (req, res, next) => {
    const result = schema.safeParse(req.body ?? {})
    if (!result.success) {
      return res.status(400).json({
        error: 'Invalid request',
        details: result.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
      })
    }
    req.body = result.data
    next()
  }
}

// Validates the query string. Express 5 makes req.query read-only, so the parsed result is on req.validatedQuery.
export function validateQuery(schema) {
  return (req, res, next) => {
    const result = schema.safeParse(req.query)
    if (!result.success) {
      return res.status(400).json({
        error: 'Invalid request',
        details: result.error.issues.map((i) => ({ field: i.path.join('.') || (i.keys ?? []).join(', '), message: i.message })),
      })
    }
    req.validatedQuery = result.data
    next()
  }
}

ALTER TABLE chunks ADD COLUMN IF NOT EXISTS embedding_model text;

CREATE OR REPLACE FUNCTION match_chunks(p_repo_id uuid, p_embedding vector, p_limit int DEFAULT 6)
RETURNS TABLE (
  id uuid,
  filepath text,
  name text,
  chunk_type text,
  start_line integer,
  end_line integer,
  code text,
  similarity double precision
)
LANGUAGE sql
STABLE
AS $$
  SELECT
    c.id,
    f.filepath,
    c.name,
    c.chunk_type,
    c.start_line,
    c.end_line,
    c.code,
    1 - (c.embedding <=> p_embedding) AS similarity
  FROM chunks c
  JOIN files f ON f.id = c.file_id
  WHERE c.repo_id = p_repo_id
    AND c.embedding IS NOT NULL
    AND c.embedding_model = 'gemini-embedding-001'
  ORDER BY c.embedding <=> p_embedding
  LIMIT p_limit;
$$;

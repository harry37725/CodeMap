/*
# Add match_chunks RPC for pgvector similarity search

1. Functions
- `match_chunks(p_repo_id uuid, p_embedding vector, p_limit int)`:
  Returns the top-N chunks for a repo ranked by cosine similarity to the query embedding.
  Joins chunks to files to include the filepath in results.
  Uses `<=>` (cosine distance) from pgvector with the HNSW index.

2. Notes
- SECURITY DEFINER so the service-role client can call it; the function only reads chunks + files.
- Returns columns: id, filepath, name, chunk_type, start_line, end_line, code, similarity.
*/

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
  ORDER BY c.embedding <=> p_embedding
  LIMIT p_limit;
$$;

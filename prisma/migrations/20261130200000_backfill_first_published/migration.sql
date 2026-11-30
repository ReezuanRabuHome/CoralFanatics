-- Products published before firstPublishedAt existed: the date they went live is their first publish.
UPDATE "Product" SET "firstPublishedAt" = "publishedAt" WHERE "status" = 'PUBLISHED' AND "firstPublishedAt" IS NULL;

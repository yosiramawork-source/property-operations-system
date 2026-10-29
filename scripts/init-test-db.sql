-- Runs once, on first container start. Creates the database used by `npm test`.
-- Tests never touch operator_platform (the "production-shaped" local database).
CREATE DATABASE operator_platform_test OWNER operator;

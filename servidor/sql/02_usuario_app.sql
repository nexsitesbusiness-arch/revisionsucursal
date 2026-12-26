-- Usuario de la app con permisos mínimos. Cambia 'CAMBIAR_CLAVE' por una clave segura
-- (guárdala en Secret Manager, nunca en el código).
CREATE USER IF NOT EXISTS 'revision_app'@'%' IDENTIFIED BY 'CAMBIAR_CLAVE';
GRANT SELECT, INSERT, UPDATE, DELETE ON usuarios TO 'revision_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON intentos_login TO 'revision_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON sesiones TO 'revision_app'@'%';
GRANT SELECT, INSERT, UPDATE ON configuracion TO 'revision_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON documentos TO 'revision_app'@'%';
GRANT SELECT, INSERT, DELETE ON evidencias TO 'revision_app'@'%';
-- Documentos eliminados: solo leer e insertar (la copia no se puede borrar desde la app).
GRANT SELECT, INSERT ON documentos_eliminados TO 'revision_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON limites TO 'revision_app'@'%';
-- Tramos archivados de la bitácora (04_fase2.sql): solo leer.
GRANT SELECT ON bitacora_tramos TO 'revision_app'@'%';
-- Bitácora: solo leer e insertar.
GRANT SELECT, INSERT ON bitacora TO 'revision_app'@'%';

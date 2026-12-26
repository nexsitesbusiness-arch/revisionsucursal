-- Fase 1 de la auditoría (25-12-2026). Se puede ejecutar más de una vez (no borra nada).
-- Aplicar en producción con el usuario administrador de la base, después de un respaldo:
--   mysql ... revision < servidor/sql/03_fase1.sql
-- y luego dar los permisos (cambiar el nombre de la base si no es "revision"):
--   GRANT SELECT, INSERT ON revision.documentos_eliminados TO 'revision_app'@'%';
--   GRANT SELECT, INSERT, UPDATE, DELETE ON revision.limites TO 'revision_app'@'%';

-- Documentos eliminados: copia completa antes de borrar. Solo inserción para la app (sin UPDATE ni DELETE),
-- así un borrado por error se recupera sin restaurar toda la base. Las fotos quedan en "evidencias".
CREATE TABLE IF NOT EXISTS documentos_eliminados (
  n BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  id VARCHAR(40) NOT NULL,
  tipo VARCHAR(20) NOT NULL,
  nombre VARCHAR(200) NOT NULL,
  sucursal VARCHAR(120) NOT NULL DEFAULT '',
  estado VARCHAR(20) NOT NULL,
  datos LONGTEXT NOT NULL,
  eliminado_por CHAR(32) NULL,
  eliminado_en_ms BIGINT NOT NULL,
  INDEX (id), INDEX (eliminado_en_ms)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Límites de uso por usuario (peticiones por minuto, eventos de bitácora por hora).
CREATE TABLE IF NOT EXISTS limites (
  clave VARCHAR(80) NOT NULL PRIMARY KEY,
  n INT NOT NULL DEFAULT 0,
  hasta BIGINT NOT NULL DEFAULT 0,
  INDEX (hasta)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

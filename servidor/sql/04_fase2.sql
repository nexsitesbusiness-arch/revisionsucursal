-- Fase 2 de la auditoría (12-2026). Se puede ejecutar más de una vez (no borra datos).
-- Aplicar en producción con el usuario administrador de la base, después de un respaldo, con el cliente mysql
-- (usa DELIMITER):   mysql ... revision < servidor/sql/04_fase2.sql
-- y luego dar el permiso (cambiar el nombre de la base si no es "revision"):
--   GRANT SELECT ON revision.bitacora_tramos TO 'revision_app'@'%';

-- Tramos archivados de la bitácora (conservación de 2 años sin romper la cadena).
-- Cada tramo guarda el primer y el último número, el hash anterior al primero y el hash del último:
-- la verificación sigue la cadena desde ahí. Lo escribe solo servidor/depurar.php (usuario administrador);
-- la app solo lo lee.
CREATE TABLE IF NOT EXISTS bitacora_tramos (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  desde_n BIGINT NOT NULL UNIQUE,
  hasta_n BIGINT NOT NULL UNIQUE,
  hash_anterior CHAR(64) NOT NULL,
  hash_fin CHAR(64) NOT NULL,
  filas BIGINT NOT NULL,
  desde_ts BIGINT NOT NULL,
  hasta_ts BIGINT NOT NULL,
  archivo VARCHAR(255) NOT NULL,
  archivo_sha256 CHAR(64) NOT NULL,
  creado_en_ms BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- La bitácora sigue sin poder borrarse, salvo los registros de un tramo ya archivado, con más de 700 días y solo si
-- quien borra lo pide de forma explícita (@revision_depurar = 1, lo pone depurar.php). El usuario de la app no tiene
-- permiso DELETE sobre la bitácora. La antigüedad impide que alguien con el usuario de depuración invente un tramo
-- reciente y borre lo de los últimos días.
DROP TRIGGER IF EXISTS bitacora_sin_delete;
DELIMITER $$
CREATE TRIGGER bitacora_sin_delete BEFORE DELETE ON bitacora FOR EACH ROW
BEGIN
  IF NOT (@revision_depurar <=> 1 AND OLD.n <= (SELECT COALESCE(MAX(hasta_n), 0) FROM bitacora_tramos)
          AND OLD.ts_ms < (UNIX_TIMESTAMP() - 700 * 86400) * 1000) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La bitacora no se puede borrar (solo tramos archivados)';
  END IF;
END$$
DELIMITER ;

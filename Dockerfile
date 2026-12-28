# Imagen para Google Cloud Run: Apache + PHP 8.3 sirviendo la app y la API.
# La conexión a la base (Cloud SQL) se configura con variables de entorno y Secret Manager.
# Imagen base fija por su huella (digest): la misma en cada construcción. Para actualizarla (al menos una vez al mes,
# por parches de seguridad), ver DEPLOY.md "Actualizar la imagen base". PHP 8.3 tiene soporte de seguridad hasta el 31-12-2027.
FROM mirror.gcr.io/library/php:8.3-apache@sha256:358bdcd2649e07dd0a5f77e0e2790d55665685c313c138e9d3e9cd8183e3ebdc

RUN docker-php-ext-install pdo_mysql opcache \
 && a2enmod headers rewrite remoteip deflate \
 && echo "expose_php = Off" > /usr/local/etc/php/conf.d/seguridad.ini \
 && echo "display_errors = Off" >> /usr/local/etc/php/conf.d/seguridad.ini \
 && echo "log_errors = On" >> /usr/local/etc/php/conf.d/seguridad.ini \
 && echo "session.cookie_httponly = 1" >> /usr/local/etc/php/conf.d/seguridad.ini \
 && echo "post_max_size = 32M" >> /usr/local/etc/php/conf.d/seguridad.ini \
 && printf "opcache.enable=1\nopcache.validate_timestamps=0\nopcache.memory_consumption=64\n" > /usr/local/etc/php/conf.d/opcache.ini

COPY servidor/apache.conf /etc/apache2/sites-available/000-default.conf
RUN sed -i 's/^ServerTokens .*/ServerTokens Prod/; s/^ServerSignature .*/ServerSignature Off/' /etc/apache2/conf-available/security.conf \
 && sed -i 's/Listen 80/Listen ${PORT}/' /etc/apache2/ports.conf

WORKDIR /var/www/app
# Solo los archivos de la app (ver .dockerignore, que es una lista de lo permitido). Quedan de root y solo lectura
# para Apache (www-data): la app no escribe en disco (sesiones y fotos van a la base).
COPY --chown=root:root . /var/www/app
RUN chmod -R a+rX,go-w /var/www/app

ENV PORT=8080
EXPOSE 8080

FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /src
COPY pom.xml .
RUN mvn --batch-mode dependency:go-offline
COPY src src
RUN mvn --batch-mode --offline -DskipTests package

FROM eclipse-temurin:21-jre-alpine
WORKDIR /app
RUN addgroup -g 1000 vaultsync && \
    adduser -u 1000 -G vaultsync -s /bin/sh -D vaultsync && \
    mkdir -p /data && chown -R vaultsync:vaultsync /data
COPY --from=build /src/target/*.jar app.jar
USER vaultsync
EXPOSE 8443
ENV SPRING_PROFILES_ACTIVE=docker
VOLUME /data
ENTRYPOINT ["java", "-jar", "app.jar"]

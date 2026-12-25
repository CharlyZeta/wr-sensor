# Pack de un jar ya construido (mvn -o install -DskipTests en services/)
FROM eclipse-temurin:25-jre
WORKDIR /app
COPY target/*.jar app.jar
RUN useradd --system --uid 10001 app
USER app
EXPOSE 8080
ENTRYPOINT ["java", "-jar", "app.jar"]

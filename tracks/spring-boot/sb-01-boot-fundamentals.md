# Spring Boot fundamentals: what Boot adds, startup, auto-configuration and configuration
<!-- day: 1 | short: Boot fundamentals -->

Spring Boot is Spring plus **opinionated defaults**: starters that pull in compatible libraries, auto-configuration that creates beans based on what's on the classpath, an embedded server, externalised configuration and production features (Actuator). Interviewers ask "what does Boot actually do at startup?", "how does auto-configuration decide?", "how do you override it?" and "how is configuration resolved?". This track goes deeper on Spring Boot than the Java track's [Spring internals](#java-06-spring-core) module, which covers dependency injection, proxies and `@Transactional`; read that one first if you haven't.

> **From your work** — Your main backend is Spring Boot 2.7 on Java 11, about 430 endpoints across ~59 controllers, using Web, Data JPA, Security, Scheduling, Async, Events, Lifecycle and Actuator, plus Spring Kafka and Spring Cloud AWS for SQS. You've also built a separate Spring Boot service (the product-passport API on Elastic Beanstalk). Hashedin work was Spring Boot too (Amazon eInvoice APIs, Elevance services). This track uses those as your examples throughout.

## Spring vs Spring Boot

| | Spring Framework | Spring Boot |
|---|---|---|
| What it is | The container, DI, AOP, MVC, transactions, data access abstractions | Conventions on top of Spring |
| Configuration | You declare every bean (XML or Java config) | Auto-configured beans, overridable |
| Dependencies | You pick compatible versions | **Starters** plus a managed BOM of tested versions |
| Server | Deploy a WAR to Tomcat | Embedded Tomcat, Jetty or Undertow in an executable jar |
| Production | Build it yourself | Actuator: health, metrics, info, probes |

## Starters and dependency management
- A **starter** (`spring-boot-starter-web`, `-data-jpa`, `-security`, `-actuator`, `-validation`) is a dependency bundle: no code, just a curated set of libraries.
- The Boot parent POM or `spring-boot-dependencies` BOM fixes versions for hundreds of libraries, so Jackson, Hibernate, Tomcat and Netty are known to work together. Override a version with a property (`<jackson-bom.version>`) only when you must.
- **Exclude** what you don't want: swap Tomcat for Jetty by excluding `spring-boot-starter-tomcat`.

## What happens in `SpringApplication.run()`

```flow
title: Spring Boot startup sequence
m: main() → SpringApplication.run [client]
e: Prepare Environment\n(property sources, profiles)
b: Print banner,\ncreate ApplicationContext
i: Load bean definitions\n(component scan, @Bean, auto-config)
p: BeanFactoryPostProcessors\n(@Configuration parsing, conditions)
c: Instantiate singletons\n(BeanPostProcessors, proxies)
w: Start embedded web server
r: Runners: ApplicationRunner,\nCommandLineRunner
a: ApplicationReadyEvent\n(readiness = accepting) [worker]
m -> e
e -> b
b -> i
i -> p
p -> c
c -> w
w -> r
r -> a
```

1. **Deduce the application type** (servlet, reactive or none) from the classpath.
2. **Prepare the `Environment`:** load property sources in precedence order, activate profiles. `EnvironmentPostProcessor`s can add sources (this is how config servers and secrets managers plug in).
3. **Create the `ApplicationContext`** (`AnnotationConfigServletWebServerApplicationContext` for MVC).
4. **Register bean definitions:** component scanning from the main class's package downward, `@Bean` methods, and auto-configuration imports.
5. **Run `BeanFactoryPostProcessor`s:** `ConfigurationClassPostProcessor` parses `@Configuration` classes and evaluates `@Conditional`s.
6. **Instantiate non-lazy singletons:** constructor injection, `BeanPostProcessor`s (proxies for transactions, async, caching, security), `@PostConstruct`.
7. **Start the web server** (as a `SmartLifecycle` bean), then other lifecycle beans by phase (listener containers).
8. **Call runners** (`ApplicationRunner`, `CommandLineRunner`), then publish **`ApplicationReadyEvent`**; the readiness state becomes `ACCEPTING_TRAFFIC`.

**Events in order:** `ApplicationStartingEvent` → `ApplicationEnvironmentPreparedEvent` → `ApplicationContextInitializedEvent` → `ApplicationPreparedEvent` → `ContextRefreshedEvent` → `ApplicationStartedEvent` → `ApplicationReadyEvent` (or `ApplicationFailedEvent`).

> **Rule of thumb** — Start background work (pollers, warm-up, consumers that need everything ready) on `ApplicationReadyEvent` or in a `SmartLifecycle` bean, not in `@PostConstruct`. During `@PostConstruct`, proxies around the bean and other beans may not be ready.

### Startup failures you should recognise
- `NoSuchBeanDefinitionException` / "required a bean of type X that could not be found": missing component scan (class outside the main package), missing starter, or a condition not met.
- `NoUniqueBeanDefinitionException`: two candidates; use `@Primary` or `@Qualifier`.
- Circular references (forbidden by default since 2.6): redesign.
- `Port 8080 already in use`; datasource URL missing ("Failed to configure a DataSource").
- The **failure analyser** prints a readable "APPLICATION FAILED TO START" with an action; read it before the stack trace.

## Auto-configuration in depth

### How it's found
- `@SpringBootApplication` = `@SpringBootConfiguration` + `@EnableAutoConfiguration` + `@ComponentScan`.
- `@EnableAutoConfiguration` imports every class listed in `META-INF/spring/org.springframework.boot.autoconfigure.AutoConfiguration.imports` (Boot 2.7+/3; older versions used `spring.factories`) across all jars.
- Auto-configurations are processed **after** your own configuration, so they can back off when you've defined something.

### How it decides: conditions

| Condition | Bean created when… |
|---|---|
| `@ConditionalOnClass(DataSource.class)` | A class is on the classpath |
| `@ConditionalOnMissingBean(DataSource.class)` | You haven't defined one (your bean wins) |
| `@ConditionalOnProperty(prefix="app.cache", name="enabled", havingValue="true")` | A property has a value |
| `@ConditionalOnBean` | Another bean exists |
| `@ConditionalOnWebApplication` | It's a web app (servlet or reactive) |
| `@ConditionalOnResource`, `@ConditionalOnExpression`, `@ConditionalOnCloudPlatform` | Resource exists, SpEL true, running on Kubernetes etc. |

Example (simplified) of how `DataSourceAutoConfiguration` thinks: *if* `DataSource` and an embedded or JDBC driver class are present, *and* no `DataSource` bean was defined, *then* create a HikariCP `DataSource` bound to `spring.datasource.*`.

### Overriding and debugging
- **Define your own bean** of that type → most auto-configs back off (`@ConditionalOnMissingBean`).
- **Tune via properties** (`spring.datasource.hikari.maximum-pool-size=20`) before replacing beans.
- **Exclude** an auto-configuration: `@SpringBootApplication(exclude = DataSourceAutoConfiguration.class)` or `spring.autoconfigure.exclude`.
- **Customizer beans** adjust auto-configured objects without replacing them: `Jackson2ObjectMapperBuilderCustomizer`, `WebServerFactoryCustomizer`, `RestTemplateBuilder`/`RestClient.Builder`.
- **Debug:** run with `--debug` (or `debug=true`) to print the **condition evaluation report** (positive and negative matches with reasons), or hit `/actuator/conditions`.

### Writing your own starter (a senior question)
For a shared concern across services (company-wide logging, auth client, a standard Kafka setup):
1. An `autoconfigure` module with `@AutoConfiguration` classes guarded by conditions and bound to `@ConfigurationProperties`.
2. Register them in `META-INF/spring/…AutoConfiguration.imports`.
3. A `starter` module that depends on it plus the libraries.
4. Every bean `@ConditionalOnMissingBean` so applications can override; ordering with `@AutoConfiguration(after = …)`.
5. Test with `ApplicationContextRunner` (fast, no full app) asserting beans exist or back off under given properties and classpaths.

```java
@AutoConfiguration
@ConditionalOnClass(AuditClient.class)
@EnableConfigurationProperties(AuditProperties.class)
public class AuditAutoConfiguration {
    @Bean @ConditionalOnMissingBean
    AuditClient auditClient(AuditProperties props, RestClient.Builder builder) {
        return new AuditClient(builder.baseUrl(props.url()).build(), props.timeout());
    }
}
```

## Externalised configuration

### Precedence (highest wins, simplified)
1. Command-line arguments (`--server.port=9090`)
2. `SPRING_APPLICATION_JSON`
3. OS environment variables (`SPRING_DATASOURCE_URL` maps to `spring.datasource.url` by relaxed binding)
4. Java system properties (`-D`)
5. Profile-specific files outside the jar, then inside the jar (`application-prod.yml`)
6. Default files outside the jar, then inside (`application.yml`)
7. `@PropertySource` and defaults

In Kubernetes, that means **ConfigMaps and Secrets mounted as env vars or files override what's baked into the image**, which is what you want: one image, configuration per environment.

### Profiles
- `spring.profiles.active=prod` (often from an env var). Files `application-{profile}.yml`, multi-document YAML with `spring.config.activate.on-profile`.
- **Profile groups** (`spring.profiles.group.prod=aws,postgres`).
- Keep profiles for environment differences, not for feature toggles (use properties or feature flags).
- `@Profile("!prod")` on beans for dev-only components (seeders, mock clients).

### Typed configuration with @ConfigurationProperties
```java
@ConfigurationProperties(prefix = "ingestion")
@Validated
public record IngestionProperties(
    @Min(1) int batchSize,                 // ingestion.batch-size=500
    @NotNull Duration maxPollInterval,     // ingestion.max-poll-interval=2h
    Map<String, Integer> queuePermits      // ingestion.queue-permits.lca-sensitivity=10
) {}
```
- Relaxed binding (`batch-size`, `batchSize`, `BATCH_SIZE`), type conversion (`Duration` from `2h`, `DataSize` from `10MB`), validation at startup (fail fast on bad config), IDE metadata via the configuration processor.
- Prefer it over scattered `@Value("${...}")`, which isn't validated, is hard to find and can't express structure.

### Secrets
- Never commit secrets. Inject via environment or mounted files (Kubernetes Secrets, the Secrets Store CSI driver for Key Vault or AWS Secrets Manager), or `spring.config.import=aws-secretsmanager:…` / `configtree:/etc/secrets/`.
- Rotate without redeploying where possible (short-lived credentials, IAM roles for service accounts instead of keys).

> **From your work** — Your backend loaded secrets from Azure Key Vault through the CSI driver on AKS, then moved to AWS (EKS with IAM roles) during the migration to `eu-central-1`. The configuration story to tell: one image promoted across environments, environment-specific values from ConfigMaps and secrets, and settings like the async pool size, Kafka poll interval and per-queue permits held in configuration rather than code.

## Packaging and running
- **Executable fat jar:** your classes plus dependency jars nested inside, launched by Boot's `JarLauncher`.
- **Layered jars** (`java -Djarmode=layertools -jar app.jar extract`, or `tools` in 3.3+): split into dependencies, snapshot dependencies, resources and application layers, so Docker rebuilds only the thin application layer on each change.
- **Buildpacks:** `mvn spring-boot:build-image` builds an OCI image without a Dockerfile, with a memory calculator that sets JVM flags from the container limit.
- **Multi-stage Dockerfile** (what most teams do): Maven/Gradle build stage → slim JRE runtime stage, non-root user, `MaxRAMPercentage`.

```dockerfile
FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /src
COPY pom.xml .
RUN mvn -q dependency:go-offline
COPY src ./src
RUN mvn -q package -DskipTests && java -Djarmode=tools -jar target/app.jar extract --layers --launcher --destination /layers

FROM eclipse-temurin:21-jre
RUN useradd -r app
USER app
COPY --from=build /layers/dependencies/ ./
COPY --from=build /layers/spring-boot-loader/ ./
COPY --from=build /layers/application/ ./
ENTRYPOINT ["java", "-XX:MaxRAMPercentage=75", "org.springframework.boot.loader.launch.JarLauncher"]
```

> **From your work** — You containerised the backend with a multi-stage Dockerfile (Maven build → JRE runtime, including OS dependencies such as Ghostscript for the PDF chunker) and deployed it to AKS, later EKS, with GitHub Actions. Layered jars are the improvement to mention if asked how to speed up image builds and pulls.

## Say it

> **30 seconds** — Spring Boot adds starters with a managed set of versions, auto-configuration that creates beans conditionally based on the classpath, properties and the beans you've defined, an embedded server, externalised configuration and Actuator. At startup it prepares the environment, registers bean definitions, evaluates conditions, creates singletons with their proxies, starts the server and lifecycle beans, runs runners and publishes ApplicationReadyEvent. I override auto-configuration with properties first, then customizers, then my own beans, and debug it with the condition report.

> **2 minutes** — The value of Boot is defaults you can override in layers. Starters and the dependency BOM give me compatible libraries. Auto-configuration classes are imported from every jar and guarded by conditions, mostly ConditionalOnClass and ConditionalOnMissingBean, and they run after my own configuration, so defining my own bean makes theirs back off. When something surprising happens, the condition evaluation report says exactly which configurations matched and why. Configuration comes from a precedence chain where command-line and environment variables beat files, so in Kubernetes one image gets per-environment values from ConfigMaps and secrets. I bind settings into validated @ConfigurationProperties records so bad config fails at startup rather than at 2 a.m. For shared concerns across services, I'd write a starter with conditional, overridable beans and test it with ApplicationContextRunner. And I keep heavy work out of @PostConstruct, starting it on ApplicationReadyEvent or in a SmartLifecycle bean.

## Scenarios

<details class="q"><summary>You add spring-boot-starter-data-jpa and the app fails with "Failed to configure a DataSource". Why, and what are your options?</summary>

The starter put JPA and Hikari on the classpath, so `DataSourceAutoConfiguration` activated, but no `spring.datasource.url` is set and no embedded database is present. Options: provide the URL and credentials (per profile), add an embedded database for local development or tests, or if this app shouldn't have a database, exclude `DataSourceAutoConfiguration` (and the JPA ones) or remove the starter.
</details>

<details class="q"><summary>Your custom ObjectMapper bean breaks Spring's default JSON settings (dates, modules). What's the better approach?</summary>

Defining your own `ObjectMapper` replaces Boot's, which was built by `Jackson2ObjectMapperBuilder` with registered modules (Java time, parameter names) and `spring.jackson.*` properties. Instead, set `spring.jackson.*` properties or register a `Jackson2ObjectMapperBuilderCustomizer` bean to adjust the auto-configured one. Replace beans only when customisation can't express what you need.
</details>

<details class="q"><summary>A value works locally but in Kubernetes the app uses a different one. How do you find where it comes from?</summary>

Check the precedence chain: environment variables from the deployment (relaxed binding: `INGESTION_BATCHSIZE` overrides `ingestion.batch-size`), mounted config files, command-line args, then active profiles. Use `/actuator/env/ingestion.batch-size` (secured) to see the resolved value and which property source supplied it, and `/actuator/configprops` for bound `@ConfigurationProperties`.
</details>

<details class="q"><summary>How would you share a standard Kafka and observability setup across ten services?</summary>

Write an internal Spring Boot starter: an auto-configuration module with conditional beans (error handler, consumer factory customisers, metrics tags, tracing propagation) bound to a properties prefix, registered in the AutoConfiguration.imports file, all `@ConditionalOnMissingBean` so services can override, versioned and tested with `ApplicationContextRunner`. Services add one dependency and get consistent behaviour.
</details>

## Traps

- Putting classes outside the main application package (not scanned).
- Replacing auto-configured beans when a property or customizer would do.
- `@Value` everywhere instead of validated configuration properties.
- Secrets in `application.yml`.
- Heavy work in `@PostConstruct`.
- Profile explosion for feature flags.
- Building a new image per environment.

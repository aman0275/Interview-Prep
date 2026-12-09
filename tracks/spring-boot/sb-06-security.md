# Spring Security in depth: the filter chain, authentication, authorisation and tenant isolation
<!-- day: 4 | short: Spring Security -->

Spring Security has a reputation for being magic. It isn't: it's a chain of servlet filters, an `AuthenticationManager` that turns credentials into an authenticated principal, a `SecurityContext` that holds it, and authorisation checks at the URL and method level. Senior interviews ask how a JWT request is authenticated end to end, how you add API-key auth, how you stop one tenant reading another's data, and how CSRF, CORS and password storage really work. The production-services module in the Java track gives the [short version](#java-08-production-services); this is the deep one.

## Architecture: how a request gets secured

```flow
title: Spring Security request path
c: Client [client]
t: Tomcat filter chain [lb]
d: DelegatingFilterProxy\n(springSecurityFilterChain)
f: FilterChainProxy\npicks a SecurityFilterChain
s: Security filters\nCORS, CSRF, auth, …
am: AuthenticationManager\n→ providers
sc: SecurityContextHolder\n(principal for this request) [cache]
az: AuthorizationFilter\nURL rules [worker]
app: DispatcherServlet\n→ @PreAuthorize methods
c -> t
t -> d
d -> f
f -> s
s -> am : credentials
am -> sc : authenticated
sc -> az
az -> app : allowed
```

1. **`DelegatingFilterProxy`** is a plain servlet filter registered with Tomcat that delegates to a Spring bean named `springSecurityFilterChain`, so security filters can be Spring beans with injection.
2. That bean is **`FilterChainProxy`**, which holds one or more **`SecurityFilterChain`s** and picks the first whose request matcher fits (`/api/**` stateless JWT, `/admin/**` session login, `/actuator/**` basic auth).
3. Each chain is an ordered list of filters, including: `CorsFilter`, `CsrfFilter`, `LogoutFilter`, authentication filters (`UsernamePasswordAuthenticationFilter`, `BearerTokenAuthenticationFilter`, `BasicAuthenticationFilter`, your custom one), `ExceptionTranslationFilter` (turns auth exceptions into 401/403), and finally `AuthorizationFilter`.
4. Authentication filters build an unauthenticated `Authentication` token from the request and pass it to the **`AuthenticationManager`** (usually `ProviderManager`), which asks each **`AuthenticationProvider`** that supports that token type (`DaoAuthenticationProvider` for passwords, `JwtAuthenticationProvider` for JWTs).
5. On success, the authenticated `Authentication` (principal + authorities) is stored in the **`SecurityContextHolder`**, a `ThreadLocal` by default, cleared at the end of the request.
6. **Authorisation** happens at the URL level (`AuthorizationFilter`, rules in `authorizeHttpRequests`) and at the method level (`@PreAuthorize`, via AOP proxies).

```java
@Bean
@Order(1)
SecurityFilterChain api(HttpSecurity http, ApiKeyFilter apiKeyFilter) throws Exception {
    return http
        .securityMatcher("/api/**")
        .csrf(csrf -> csrf.disable())                                  // stateless bearer-token API
        .cors(Customizer.withDefaults())
        .sessionManagement(s -> s.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
        .addFilterBefore(apiKeyFilter, BearerTokenAuthenticationFilter.class)
        .authorizeHttpRequests(a -> a
            .requestMatchers(HttpMethod.GET, "/api/public/**").permitAll()
            .requestMatchers("/api/admin/**").hasRole("ADMIN")
            .anyRequest().authenticated())
        .oauth2ResourceServer(o -> o.jwt(j -> j.jwtAuthenticationConverter(rolesFromClaims())))
        .exceptionHandling(e -> e.authenticationEntryPoint(problemDetailEntryPoint()))
        .build();
}
```

## Authentication options

### JWT resource server (stateless APIs)
- The client sends `Authorization: Bearer <token>`. `BearerTokenAuthenticationFilter` extracts it; a `JwtDecoder` verifies the **signature** (public keys from the issuer's JWKS endpoint, cached), **expiry** (`exp`, with small clock skew), **issuer** (`iss`) and ideally **audience** (`aud`).
- A `JwtAuthenticationConverter` maps claims (`roles`, `scope`, `company_id`) to authorities and principal details.
- **Trade-offs:** no server-side session lookup (scales well), but revocation is hard: keep access tokens short-lived (minutes), use refresh tokens with rotation, and keep a denylist for emergencies (logout everywhere, compromised account).
- **Self-issued tokens** (your app signs JWTs itself after login): sign with an asymmetric key (RS256/ES256) so other services can verify without the secret; rotate keys with a `kid` header.

### OAuth2 / OpenID Connect login (browser apps)
- `oauth2Login()` implements the authorisation-code flow with an identity provider (Google, Okta, Cognito, Entra ID); the app gets an ID token (who the user is) and keeps a session.
- For SPAs, the modern recommendation is a **backend-for-frontend**: the server holds tokens, the browser holds an `HttpOnly`, `Secure`, `SameSite` session cookie. Avoid storing tokens in `localStorage` (readable by any XSS).

### Sessions (form login)
- Server-side session with a `JSESSIONID` cookie; works well for server-rendered apps. Scale with Spring Session (Redis) so any pod can serve any user.
- Requires **CSRF protection** because browsers send cookies automatically.

### API keys (service or partner access)
```java
@Component
class ApiKeyFilter extends OncePerRequestFilter {
    private final ApiKeyService keys;                // looks up hashed keys; cached in Caffeine
    ApiKeyFilter(ApiKeyService keys) { this.keys = keys; }

    @Override
    protected void doFilterInternal(HttpServletRequest req, HttpServletResponse res, FilterChain chain)
            throws ServletException, IOException {
        String raw = req.getHeader("X-API-Key");
        if (raw != null) {
            keys.authenticate(raw).ifPresentOrElse(
                client -> SecurityContextHolder.getContext().setAuthentication(client.toAuthentication()),
                () -> { throw new BadCredentialsException("invalid API key"); });
        }
        chain.doFilter(req, res);
    }
}
```
- Store **hashes** of keys (like passwords), show the key once at creation, support multiple active keys per client for rotation, scope keys to specific APIs and tenants, rate-limit per key, and log usage.
- `OncePerRequestFilter` guarantees one execution per request (including forwards and error dispatches).

> **From your work** — Your product-passport service (rocketData) authenticates partners with **API keys plus JWT, cached in Caffeine**, and the main platform uses JWT auth with **re-authentication** for sensitive actions, **permission gating**, a **rate-limited authenticate endpoint**, **5-minute tokens**, an **unlock cron** for locked accounts, input sanitising and a **CSP header**. Your admin tool used JWT roles (admin, editor, approver, viewer) with maker-checker approval. Together that's a complete answer to "how did you secure your APIs?": authentication, short token lifetimes, step-up for risky actions, abuse protection and role-based authorisation.

## Authorisation

### URL rules vs method security
- URL rules are coarse: "admins only under `/api/admin`". Method security expresses business rules where they belong:

```java
@EnableMethodSecurity
@Configuration class MethodSecurityConfig {}

@Service
class EmissionFactorService {
    @PreAuthorize("hasRole('APPROVER')")
    public void approve(long changeId) { ... }

    @PreAuthorize("@tenantGuard.canAccess(authentication, #companyId)")
    public List<FactorDto> list(long companyId) { ... }

    @PostAuthorize("returnObject.ownerId == authentication.principal.userId")
    public Report get(long reportId) { ... }
}
```
- Roles vs authorities: `hasRole('ADMIN')` checks the authority `ROLE_ADMIN`; fine-grained permissions (`factor:approve`) map better to real systems than a handful of roles.
- `@PostFilter` filters returned collections, but filtering in memory doesn't scale; filter in the query instead.

### Tenant isolation and object-level checks (the bug that matters)
The most common serious vulnerability in multi-tenant SaaS is **IDOR / broken object-level authorisation**: `GET /api/companies/42/reports/7` works for a user of company 41 because the code trusts the IDs in the path.

Defence in depth:
1. Derive the tenant from the **authenticated principal**, not the request; if the path has a company ID, check it matches.
2. Every query is tenant-scoped (`WHERE company_id = :currentCompany`), ideally enforced centrally: a repository base method, a Hibernate filter, or Postgres **row-level security** keyed on a session variable.
3. Method security for ownership checks (`@PreAuthorize` with a guard bean).
4. Tests that try cross-tenant access for every endpoint family.

> **From your work** — On your agent platform, `auth_token` and `company_id` travel as **session attributes the model never sees**, and tools call platform APIs with the caller's own token so the APIs enforce authorisation. That's the same principle applied to LLM agents: tenant identity comes from the authenticated session, never from user- or model-supplied input.

## CSRF, CORS and browser security

| Topic | What it is | Spring config |
|---|---|---|
| **CSRF** | A malicious site makes the victim's browser send a request with their cookies | Enabled by default; needed for cookie/session auth; safe to disable for pure bearer-token APIs; for SPAs use `CookieCsrfTokenRepository` |
| **CORS** | The browser blocks cross-origin JS calls unless the server allows the origin | `cors()` with a `CorsConfigurationSource`: explicit origins, methods, headers; never `*` with credentials |
| **CSP** | Restricts where scripts, styles and frames can load from; strong XSS mitigation | `headers(h -> h.contentSecurityPolicy(...))` |
| HSTS, X-Content-Type-Options, frame options | Force HTTPS, prevent MIME sniffing, clickjacking | Defaults in `headers()` |
| Cookies | `HttpOnly` (no JS access), `Secure`, `SameSite=Lax/Strict` | Session cookie config |

## Passwords and credentials
- `PasswordEncoder` with **bcrypt**, **scrypt** or **Argon2** (slow, salted hashes); `DelegatingPasswordEncoder` stores `{bcrypt}…` so algorithms can be upgraded over time.
- Never log credentials or tokens; mask them in request logs.
- **Brute force:** rate-limit login per account and per IP, lock or slow down after failures, alert on spikes, and offer MFA.
- Service-to-service: mTLS or OAuth2 client credentials; cloud workloads use IAM roles (IRSA on EKS) instead of static keys.

## Common vulnerabilities and how Spring helps

| Vulnerability | Defence |
|---|---|
| Broken object-level auth (IDOR) | Tenant-scoped queries, method security, tests |
| SQL injection | Parameterised queries everywhere, including native queries; never concatenate input |
| Mass assignment | Request DTOs with only writable fields |
| XSS | Output encoding, CSP, sanitising rich text input |
| SSRF | Allow-list outbound hosts when users supply URLs (webhooks, file imports) |
| Sensitive data exposure | DTOs without secrets; TLS; encryption at rest; log masking |
| Security misconfiguration | Actuator endpoints secured or not exposed; no default credentials; errors without stack traces |
| Vulnerable dependencies | Dependency scanning (Dependabot, OWASP dependency-check), timely Boot upgrades |

## Testing security
```java
@WebMvcTest(ReportController.class)
@Import(SecurityConfig.class)
class ReportControllerSecurityTest {
    @Autowired MockMvc mvc;
    @MockitoBean ReportService reports;

    @Test void anonymousGets401() throws Exception {
        mvc.perform(get("/api/companies/1/reports")).andExpect(status().isUnauthorized());
    }
    @Test void otherTenantGets403() throws Exception {
        mvc.perform(get("/api/companies/1/reports")
                .with(jwt().jwt(j -> j.claim("company_id", 2)).authorities(new SimpleGrantedAuthority("ROLE_VIEWER"))))
           .andExpect(status().isForbidden());
    }
}
```
- `@WithMockUser`, `jwt()`, `oauth2Login()` and `user()` request post-processors fake principals; test that forbidden paths are forbidden, not just that allowed ones work.

## Say it

> **30 seconds** — Spring Security is a filter chain: DelegatingFilterProxy hands requests to FilterChainProxy, which picks a SecurityFilterChain. Authentication filters pass credentials to the AuthenticationManager and its providers, and the result is stored in the SecurityContextHolder for the request. Authorisation happens at URL level and, for business rules, with @PreAuthorize. For APIs I use stateless JWT validation of signature, expiry, issuer and audience, short-lived tokens, and tenant checks derived from the principal on every query.

> **2 minutes** — A request enters Tomcat's filter chain, and DelegatingFilterProxy delegates to FilterChainProxy, which can hold several chains, say a stateless JWT chain for /api and a session chain for an admin UI. In the API chain, the bearer-token filter extracts the JWT, the JwtDecoder verifies its signature against the issuer's keys and checks expiry, issuer and audience, and a converter maps claims to authorities. The authenticated principal sits in the SecurityContextHolder, a ThreadLocal, for the rest of the request. URL rules give coarse access; @PreAuthorize with guard beans handles ownership and tenant checks, and every repository query is scoped to the principal's company, because broken object-level authorisation is the bug that matters most in SaaS. For partners I add an API-key filter with hashed, rotatable keys, cached lookups and per-key rate limits. CSRF stays on wherever cookies authenticate, CORS lists explicit origins, CSP limits scripts, passwords use bcrypt or Argon2, and login is rate-limited with lockout. In our platform that looked like five-minute tokens, re-authentication for sensitive actions, rate-limited login with an unlock cron, and roles like approver and viewer for the maker-checker flow.

## Scenarios

<details class="q"><summary>A pen test finds that a user can download another company's report by changing the ID in the URL. How do you fix it properly?</summary>

It's broken object-level authorisation. Immediate fix: check ownership in the service (`report.companyId == principal.companyId`) and return 404 (don't confirm existence) or 403. Proper fix: make tenant scoping structural, with repository methods that always include the principal's company, a Hibernate filter or Postgres row-level security, plus `@PreAuthorize` guards for ownership. Then add automated cross-tenant tests for every endpoint and review other endpoints with the same pattern.
</details>

<details class="q"><summary>Why is CSRF protection unnecessary for a pure bearer-token API but essential for a cookie-based app?</summary>

CSRF works because browsers attach cookies automatically to cross-site requests, so a malicious page can trigger authenticated actions. A bearer token in the `Authorization` header is never attached automatically; the attacker's page can't read it (same-origin policy), so it can't forge an authenticated request. If the API also accepts session cookies, CSRF protection must stay on.
</details>

<details class="q"><summary>A user's account is compromised. With stateless JWTs, how do you kick them out now?</summary>

Short-lived access tokens limit the window. To revoke immediately: revoke their refresh tokens (so no new access tokens), add the user or token ID (`jti`) to a denylist checked by a filter (cached, small, entries expire with the token), or bump a per-user token version claim checked against the database. Then force a password reset and re-authentication. That's the trade-off of stateless tokens: revocation needs a small amount of state.
</details>

<details class="q"><summary>How do you support both partner API keys and user JWTs on the same endpoints?</summary>

Put a custom API-key filter before the bearer-token filter in the API chain. Either filter can populate the `SecurityContext` with a principal of its kind (a partner client with scopes, or a user with roles); authorisation rules then check authorities, not the mechanism. Keep authorities aligned (partner scopes map to specific read permissions), and rate-limit and audit both.
</details>

## Traps

- Trusting tenant or user IDs from the path or body.
- Disabling CSRF on cookie-authenticated apps.
- `allowedOrigins("*")` with credentials.
- Long-lived JWTs with no revocation plan.
- Storing raw API keys or tokens in the database or logs.
- Exposing Actuator endpoints publicly.
- Only testing the "allowed" path.
- `@PreAuthorize` on methods called from the same class (proxy bypass).

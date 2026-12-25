package com.wrsensor.ingestion.infrastructure.config;

import org.springframework.boot.actuate.autoconfigure.endpoint.web.WebEndpointProperties;
import org.springframework.boot.actuate.autoconfigure.web.ManagementContextConfiguration;
import org.springframework.boot.actuate.autoconfigure.web.ManagementContextType;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Condition;
import org.springframework.context.annotation.ConditionContext;
import org.springframework.context.annotation.Conditional;
import org.springframework.core.PriorityOrdered;
import org.springframework.core.type.AnnotatedTypeMetadata;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ServerWebExchange;
import org.springframework.web.server.WebFilter;
import org.springframework.web.server.WebFilterChain;
import reactor.core.publisher.Mono;

/**
 * FEAT-0020 BR-001: el puerto de gestión solo sirve los endpoints expuestos de Actuator. El contexto
 * hijo de WebFlux hereda las rutas y filtros de la API; este filtro responde {@code 404} a todo lo demás.
 */
@ManagementContextConfiguration(value = ManagementContextType.CHILD, proxyBeanMethods = false)
@Conditional(AislamientoGestionConfig.SoloContextoHijo.class)
public class AislamientoGestionConfig {

    @Bean
    WebFilter filtroAislamientoGestion(WebEndpointProperties endpoints) {
        return new Filtro(endpoints);
    }

    /** El component scan de la aplicación también ve la clase: en el contexto principal no aplica. */
    static class SoloContextoHijo implements Condition {
        @Override
        public boolean matches(ConditionContext context, AnnotatedTypeMetadata metadata) {
            return context.getBeanFactory() != null && context.getBeanFactory().getParentBeanFactory() != null;
        }
    }

    /** {@link PriorityOrdered}: corre antes que cualquier filtro heredado, aun de máxima precedencia. */
    private record Filtro(WebEndpointProperties endpoints) implements WebFilter, PriorityOrdered {

        @Override
        public int getOrder() {
            return HIGHEST_PRECEDENCE;
        }

        @Override
        public Mono<Void> filter(ServerWebExchange exchange, WebFilterChain chain) {
            if (expuesto(exchange.getRequest().getPath().pathWithinApplication().value())) {
                return chain.filter(exchange);
            }
            exchange.getResponse().setStatusCode(HttpStatus.NOT_FOUND);
            return exchange.getResponse().setComplete();
        }

        private boolean expuesto(String path) {
            String base = endpoints.getBasePath();
            if (path.equals(base)) {
                return true;
            }
            return endpoints.getExposure().getInclude().stream()
                    .map(id -> base + "/" + id)
                    .anyMatch(ruta -> path.equals(ruta) || path.startsWith(ruta + "/"));
        }
    }
}

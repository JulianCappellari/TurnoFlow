# Medición de costos

El worker registra una fila de `usage_ledger` por ejecución del agente que llamó al simulador. Cada fila guarda el número de llamadas, el proveedor y el mes calendario UTC. El simulador tiene costo de proveedor cero. El presupuesto mensual es opcional y se guarda en microdólares enteros.

El titular configura el presupuesto en Operación. El worker abre avisos al alcanzar el 50 %, el 80 % y el 100 % del presupuesto del período. Al dejar de cumplirse una condición conserva el aviso como resuelto. La política comercial y los límites por plan dependen de D-11.

Para presupuestar un piloto, medir costos observados por separado para infraestructura, mensajería por categoría, modelo por tokens, respaldo, almacenamiento y soporte. La contribución mensual es el ingreso recurrente menos el costo variable por clínica. Los costos fijos, el alta inicial y el flujo de caja requieren mediciones propias.

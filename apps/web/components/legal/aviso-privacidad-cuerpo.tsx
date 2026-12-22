import { AVISO_PRIVACIDAD_VERSION, AVISO_PRIVACIDAD_ACTUALIZADO } from "@vicino/shared";

/**
 * El texto del Aviso de Privacidad, en UN solo sitio.
 *
 * POR QUE ESTA AQUI Y NO EN LA PAGINA. Lo leen dos superficies: /privacidad y
 * el modal que se abre desde la pantalla de verificacion. Copiar el texto en
 * las dos es el fallo que esto evita: el dia que cambie una clausula, una copia
 * se queda vieja, la persona acepta un documento distinto del publicado y el
 * consentimiento se registra con la version del otro. Un aviso desincronizado
 * no acredita nada.
 *
 * Y por que no importar la PAGINA desde el modal, que seria lo obvio:
 * app/(marketplace)/privacidad/page.tsx exporta `metadata`, y ese export no
 * puede cruzar a un grafo de cliente. Extraer el cuerpo deja la pagina con su
 * metadata y su h1, y al modal con su propia cabecera, sin dos titulos.
 *
 * No lleva "use client": es JSX puro sin estado ni efectos, asi que sirve en
 * el servidor para la pagina y viaja al cliente cuando lo pide el modal.
 */
export function AvisoPrivacidadCuerpo() {
  return (
    <>
      <p className="text-sm text-muted-foreground mb-1">
        Última actualización: {AVISO_PRIVACIDAD_ACTUALIZADO}
      </p>
      <p className="text-sm text-muted-foreground mb-8">
        Versión {AVISO_PRIVACIDAD_VERSION} — Conforme al artículo 16 de la LFPDPPP
        y artículos 26 y 27 de su Reglamento
      </p>

      <div className="prose prose-neutral dark:prose-invert prose-sm max-w-none space-y-6">
        {/* 1 */}
        <section>
          <h2 className="text-lg font-heading font-bold">1. Identidad y domicilio del Responsable</h2>
          <p>
            <strong>VICINO</strong> (en adelante, &quot;VICINO&quot;, &quot;la Plataforma&quot; o &quot;el Responsable&quot;), operado por su(s) titular(es) personas físicas con actividad empresarial, con domicilio convencional para efectos de este Aviso en la ciudad de <strong>Puebla de Zaragoza, Puebla, México</strong>, y correo electrónico de contacto <strong>admin@vicinomarket.com</strong>, es responsable del tratamiento de los datos personales que recabe de los usuarios de la Plataforma, conforme a lo dispuesto en la <strong>Ley Federal de Protección de Datos Personales en Posesión de los Particulares (LFPDPPP)</strong>, su <strong>Reglamento</strong>, los <strong>Lineamientos del Aviso de Privacidad</strong> publicados por el Instituto Nacional de Transparencia, Acceso a la Información y Protección de Datos Personales (<strong>INAI</strong>), y las demás disposiciones aplicables.
          </p>
          <p><strong>Correo de contacto:</strong> admin@vicinomarket.com</p>
        </section>

        {/* 2 */}
        <section>
          <h2 className="text-lg font-heading font-bold">2. Marco legal aplicable</h2>
          <p>El tratamiento de datos personales realizado por VICINO se rige por:</p>
          <ul className="list-disc pl-5 space-y-1">
            <li>Ley Federal de Protección de Datos Personales en Posesión de los Particulares (LFPDPPP).</li>
            <li>Reglamento de la LFPDPPP.</li>
            <li>Lineamientos del Aviso de Privacidad (DOF 17/01/2013).</li>
            <li>Recomendaciones en materia de seguridad de datos personales del INAI.</li>
            <li>Ley Federal de Protección al Consumidor (LFPC), en los aspectos aplicables a plataformas de intermediación digital.</li>
            <li>Código de Comercio y normatividad fiscal aplicable, para la conservación de datos derivados de operaciones.</li>
          </ul>
        </section>

        {/* 3 */}
        <section>
          <h2 className="text-lg font-heading font-bold">3. Naturaleza de VICINO como plataforma de intermediación</h2>
          <p>
            VICINO es una <strong>plataforma tecnológica de intermediación</strong> que conecta a compradores y vendedores particulares (los &quot;Usuarios&quot;) para facilitar la oferta, búsqueda y eventual concreción de transacciones entre ellos. <strong>VICINO no es parte de las operaciones celebradas entre Usuarios</strong>, no toma posesión de los bienes ofertados, no procesa pagos entre Usuarios y no actúa como agente, comisionista, mandatario ni representante de ninguna de las partes.
          </p>
          <p>
            En consecuencia, los datos personales que un Usuario llegue a compartir directamente con otro Usuario a través de los canales de comunicación de la Plataforma (chat, perfil público, etc.) son tratados por dicho Usuario bajo su propia responsabilidad, y VICINO únicamente actúa como Responsable respecto de los datos que recaba directamente para la prestación del servicio de la Plataforma.
          </p>
        </section>

        {/* 4 */}
        <section>
          <h2 className="text-lg font-heading font-bold">4. Datos personales que recopilamos</h2>

          <h3 className="text-base font-semibold mt-4">4.1. Datos de identificación y contacto</h3>
          <p>Nombre completo, correo electrónico, fotografías (de perfil, portadas o para publicaciones), número de teléfono celular (opcional), ubicación aproximada (ciudad, colonia o zona — <strong>nunca</strong> dirección exacta sin autorización expresa del Usuario), ID universitario o credencial de estudiante (si opta por unirse a una comunidad universitaria), nombre de usuario y contraseña cifrada.</p>

          <h3 className="text-base font-semibold mt-4">4.2. Datos personales sensibles (verificación voluntaria de identidad)</h3>
          <p>Cuando el Usuario decide acceder a niveles superiores del sistema de confianza de VICINO, podrá proporcionar de forma <strong>voluntaria y bajo consentimiento expreso</strong>:</p>
          <ul className="list-disc pl-5 space-y-1">
            <li>
              Imagen de una identificación oficial vigente que acredite su identidad,
              por anverso y reverso. VICINO acepta para este fin la <strong>Credencial
              para Votar</strong> emitida por el Instituto Nacional Electoral (INE), así
              como otras identificaciones oficiales o institucionales que la Plataforma
              habilite de tiempo en tiempo para ampliar las opciones de verificación
              disponibles para el Usuario — por ejemplo, la <strong>credencial o carnet
              de estudiante vigente</strong> emitido por una institución educativa
              reconocida, en cuyo caso VICINO recaba adicionalmente el nombre de dicha
              institución. El tipo de identificación efectivamente aceptado en cada
              momento se muestra dentro del flujo de verificación de la Plataforma.
            </li>
            <li><strong>Fotografía facial (selfie)</strong> y <strong>datos biométricos derivados del rostro</strong> utilizados para comparación facial automatizada con la identificación oficial.</li>
          </ul>
          <p>
            Estos datos son considerados <strong>datos personales sensibles</strong> conforme al artículo 3, fracción VI, de la LFPDPPP, en virtud de que pueden revelar información cuya utilización indebida podría dar lugar a discriminación o conllevar un riesgo grave para el titular. <strong>Su tratamiento requiere consentimiento expreso y por escrito</strong> (incluyendo medios electrónicos que permitan acreditarlo), el cual se otorga al activar la función de verificación dentro de la Plataforma y aceptar la casilla correspondiente.
          </p>

          <h3 className="text-base font-semibold mt-4">4.3. Datos de actividad y uso</h3>
          <p>Historial de publicaciones (productos ofertados, descripciones, fotografías cargadas), transacciones marcadas como confirmadas mutuamente entre Usuarios, calificaciones y reseñas emitidas y recibidas, contenido de mensajes intercambiados con otros Usuarios a través del chat de la Plataforma, productos guardados como favoritos, interacciones con otros perfiles (como tiendas seguidas o comunidades a las que se une), denuncias o reportes presentados, reportes de errores (crash logs) y métricas de uso (frecuencia de inicio de sesión, tiempo de permanencia, secciones visitadas). También registramos cuántas veces se abre cada enlace de contacto o red social de un Vendedor desde su perfil (sección 4.6), <strong>sin identificar a quien lo abre</strong>: solo el canal, la fecha y si había una sesión iniciada. Para evitar abusos limitamos las aperturas repetidas con un identificador temporal; si no hay sesión, ese identificador es un resumen no reversible de la dirección IP que cambia cada día y no se asocia a ninguna cuenta.</p>

          <h3 className="text-base font-semibold mt-4">4.4. Datos técnicos y de identificación digital</h3>
          <p>Dirección IP, identificador de dispositivo, tipo y versión de navegador, sistema operativo, tipo de dispositivo, fecha y hora de acceso, idioma del navegador, coordenadas de geolocalización (si el Usuario otorga permiso expreso en su navegador para personalizar el catálogo por cercanía), y cookies estrictamente necesarias para la operación de la sesión.</p>

          <h3 className="text-base font-semibold mt-4">4.5. Datos que NO recabamos</h3>
          <p>VICINO <strong>no recaba</strong>: datos patrimoniales o financieros (números de tarjetas, cuentas bancarias, CLABE), CURP, RFC, datos de salud, origen racial o étnico, creencias religiosas, opiniones políticas, preferencias sexuales, ni rastreo continuo de geolocalización en segundo plano.</p>

          <h3 className="text-base font-semibold mt-4">4.6. Datos de contacto y redes sociales que el Vendedor decide publicar</h3>
          <p>Con el Modo Vendedor activo, el Vendedor puede agregar <strong>de forma voluntaria</strong> a su perfil público enlaces a sus medios de contacto y redes sociales: su número de WhatsApp (con lada de país); su nombre de usuario o la dirección de su perfil o página en Instagram, Facebook, TikTok, YouTube, X, LinkedIn, Threads, Pinterest y Telegram; la opción de recibir mensajes por Messenger; un enlace de Google Maps y el enlace de reseñas de su Perfil de Negocio de Google.</p>
          <ul className="list-disc pl-5 space-y-1">
            <li>Estos datos son <strong>públicos</strong>: los puede ver cualquier persona que visite el perfil del Vendedor, con o sin cuenta en VICINO, y pueden ser consultados o copiados por terceros. Se recomienda publicar solo datos que el Vendedor ya haga públicos.</li>
            <li>VICINO guarda únicamente el dato que el Vendedor escribe. <strong>No</strong> inicia sesión en esas redes, <strong>no</strong> lee ni guarda sus mensajes, publicaciones, seguidores o reseñas, y <strong>no</strong> comprueba que la cuenta enlazada pertenezca al Vendedor.</li>
            <li>El Vendedor puede modificarlos o quitarlos en cualquier momento desde «Editar perfil». Al desactivar el Modo Vendedor <strong>se quitan todos</strong>.</li>
          </ul>
        </section>

        {/* 5 */}
        <section>
          <h2 className="text-lg font-heading font-bold">5. Finalidades del tratamiento</h2>

          <h3 className="text-base font-semibold mt-4">5.1. Finalidades primarias (necesarias para la relación jurídica)</h3>
          <p>El tratamiento de los datos descritos en las secciones 4.1, 4.3, 4.4 y 4.6 es <strong>indispensable</strong> para:</p>
          <ol className="list-[lower-alpha] pl-5 space-y-1">
            <li>Crear, operar y mantener la cuenta del Usuario en la Plataforma.</li>
            <li>Permitir la publicación, búsqueda y visualización de productos y servicios entre Usuarios.</li>
            <li>Facilitar la comunicación entre compradores y vendedores mediante el chat interno.</li>
            <li>Operar el sistema de <strong>confirmación mutua de transacciones</strong>.</li>
            <li>Calcular, mantener y mostrar los <strong>niveles de confianza, reputación, reseñas y rankings hiperlocales</strong> de los vendedores.</li>
            <li>Filtrar y mostrar productos cercanos en el catálogo principal con base en la ubicación geográfica del usuario.</li>
            <li>Gestionar el acceso y segmentación de usuarios en las <strong>comunidades universitarias</strong> mediante la validación de su ID o correo institucional.</li>
            <li>Moderar contenido publicado, prevenir fraudes, abusos y actividades ilícitas.</li>
            <li>Atender denuncias, disputas y solicitudes de soporte.</li>
            <li>Enviar notificaciones operativas (transaccionales) sobre la cuenta o las publicaciones del Usuario.</li>
            <li>Cumplir con obligaciones legales, fiscales y requerimientos de autoridad competente.</li>
            <li>Mostrar en el perfil público del Vendedor los medios de contacto y redes sociales que él mismo decida publicar (sección 4.6).</li>
            <li>Ofrecer al Vendedor estadísticas agregadas de cuántas veces se abrieron esos enlaces, sin identificar a las personas que los abrieron.</li>
          </ol>
          <p>La negativa al tratamiento de estos datos imposibilita la prestación del servicio.</p>

          <h3 className="text-base font-semibold mt-4">5.2. Finalidad primaria condicionada (verificación de identidad)</h3>
          <p>El tratamiento de los datos sensibles descritos en la sección 4.2 tiene como única finalidad <strong>verificar la identidad del Usuario</strong> para otorgarle un nivel superior de confianza visible en su perfil. Esta finalidad es <strong>opcional</strong>: el Usuario puede usar la Plataforma sin verificar su identidad, aunque con un nivel de confianza inferior.</p>

          <h3 className="text-base font-semibold mt-4">5.3. Finalidades secundarias (no necesarias)</h3>
          <p>Si el Usuario no manifiesta su negativa, los datos podrán también utilizarse para:</p>
          <ol className="list-[lower-alpha] pl-5 space-y-1">
            <li>Envío de comunicaciones promocionales sobre nuevas funcionalidades de la Plataforma.</li>
            <li>Análisis estadísticos <strong>anonimizados o disociados</strong> sobre el uso de la Plataforma.</li>
            <li>Mejora de la experiencia del Usuario y del sistema de recomendación de productos.</li>
          </ol>
          <p>
            <strong>El Usuario podrá negarse a estas finalidades secundarias en cualquier momento</strong> enviando un correo a admin@vicinomarket.com indicando su nombre, correo registrado y la finalidad a la que se opone, sin que ello afecte el acceso al servicio principal.
          </p>
        </section>

        {/* 6 */}
        <section>
          <h2 className="text-lg font-heading font-bold">6. Fundamento legal del tratamiento</h2>
          <p>El tratamiento se realiza con base en:</p>
          <ul className="list-disc pl-5 space-y-1">
            <li><strong>Consentimiento del titular</strong> (Art. 8 LFPDPPP): tácito para datos de identificación y contacto al registrarse, y <strong>expreso por escrito electrónico</strong> para datos sensibles (Art. 9 LFPDPPP).</li>
            <li><strong>Cumplimiento de la relación jurídica</strong> entre VICINO y el Usuario (Art. 10, fracción IV LFPDPPP).</li>
            <li><strong>Cumplimiento de obligaciones legales</strong> (Art. 10, fracción II LFPDPPP).</li>
            <li><strong>Interés legítimo</strong> para prevención de fraude y seguridad de la Plataforma, en términos compatibles con los derechos del titular.</li>
          </ul>
        </section>

        {/* 7 */}
        <section>
          <h2 className="text-lg font-heading font-bold">7. Decisiones automatizadas y sistema de niveles de confianza</h2>
          <p>VICINO opera un <strong>sistema automatizado de niveles de confianza</strong> que asigna a cada Usuario una categoría visible (de cinco niveles) con base en factores como: antigüedad de la cuenta, número de transacciones confirmadas, calificaciones recibidas, verificación de identidad y ausencia de reportes fundados.</p>
          <p>El Usuario tiene derecho a:</p>
          <ul className="list-disc pl-5 space-y-1">
            <li>Conocer la lógica general del sistema de niveles.</li>
            <li>Solicitar una <strong>revisión humana</strong> de su nivel asignado, cuando considere que existe un error material, escribiendo a admin@vicinomarket.com.</li>
            <li>Manifestar su oposición al tratamiento automatizado, en cuyo caso VICINO podrá restringir el acceso a funciones que dependen de dicho sistema.</li>
          </ul>
        </section>

        {/* 8 */}
        <section>
          <h2 className="text-lg font-heading font-bold">8. Transferencias de datos</h2>
          <p>VICINO <strong>no vende, renta ni comercializa</strong> datos personales. Los datos podrán ser transferidos, sin requerir consentimiento adicional conforme al artículo 37 LFPDPPP, a:</p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="border-b border-border">
                  <th className="text-left py-2 pr-3 font-semibold">Destinatario</th>
                  <th className="text-left py-2 pr-3 font-semibold">País</th>
                  <th className="text-left py-2 pr-3 font-semibold">Finalidad</th>
                  <th className="text-left py-2 font-semibold">Tipo</th>
                </tr>
              </thead>
              <tbody className="text-muted-foreground">
                <tr className="border-b border-border/50">
                  <td className="py-2 pr-3">Supabase Inc.</td>
                  <td className="py-2 pr-3">Estados Unidos</td>
                  <td className="py-2 pr-3">Infraestructura de base de datos y autenticación</td>
                  <td className="py-2">Encargado / Transferencia internacional</td>
                </tr>
                <tr className="border-b border-border/50">
                  <td className="py-2 pr-3">Vercel Inc.</td>
                  <td className="py-2 pr-3">Estados Unidos</td>
                  <td className="py-2 pr-3">Alojamiento web y entrega de contenido</td>
                  <td className="py-2">Encargado / Transferencia internacional</td>
                </tr>
                <tr className="border-b border-border/50">
                  <td className="py-2 pr-3">Google LLC</td>
                  <td className="py-2 pr-3">Estados Unidos</td>
                  <td className="py-2 pr-3">Autenticación OAuth (cuando el Usuario opte por iniciar sesión con Google)</td>
                  <td className="py-2">Encargado / Transferencia internacional</td>
                </tr>
                <tr>
                  <td className="py-2 pr-3">Autoridades competentes</td>
                  <td className="py-2 pr-3">México</td>
                  <td className="py-2 pr-3">Cumplimiento de requerimientos legales debidamente fundados y motivados</td>
                  <td className="py-2">Transferencia legal</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="mt-3">
            Cuando la transferencia tenga como destino un país sin nivel de protección equiparable, VICINO se asegura de que el receptor asuma, mediante cláusulas contractuales o instrumentos equivalentes, las mismas obligaciones que VICINO tiene como Responsable. Al aceptar este Aviso, el Usuario <strong>consiente expresamente</strong> las transferencias internacionales descritas.
          </p>
          <p className="mt-3">
            <strong>Enlaces a servicios de terceros.</strong> Cuando un Usuario abre un enlace de contacto o red social de un Vendedor (por ejemplo WhatsApp, Messenger, Facebook, Instagram, TikTok, YouTube, X, LinkedIn, Threads, Pinterest, Telegram o Google Maps), sale de VICINO hacia ese servicio, que trata sus datos conforme a su propio aviso de privacidad. VICINO <strong>no transfiere</strong> datos del Usuario a esos servicios ni les indica desde qué página llegó: solo abre el enlace. En WhatsApp y Messenger el mensaje que aparece escrito dice que la persona viene de VICINO e incluye la dirección del perfil del Vendedor; el Usuario decide si lo envía.
          </p>
        </section>

        {/* 9 */}
        <section>
          <h2 className="text-lg font-heading font-bold">9. Derechos ARCO</h2>
          <p>Conforme a los artículos 22 a 26 de la LFPDPPP, el titular tiene derecho a:</p>
          <ul className="list-disc pl-5 space-y-1">
            <li><strong>Acceso:</strong> conocer qué datos personales tratamos y los detalles del tratamiento.</li>
            <li><strong>Rectificación:</strong> corregir datos inexactos, incompletos o desactualizados.</li>
            <li><strong>Cancelación:</strong> solicitar la supresión de sus datos cuando considere que no se requieren para alguna de las finalidades, fueran tratados en contravención a la ley, o haya finalizado la relación contractual.</li>
            <li><strong>Oposición:</strong> oponerse al tratamiento de sus datos para finalidades específicas.</li>
          </ul>

          <h3 className="text-base font-semibold mt-4">Procedimiento para ejercer derechos ARCO</h3>
          <p>La solicitud debe enviarse a <strong>admin@vicinomarket.com</strong> e incluir:</p>
          <ol className="list-decimal pl-5 space-y-1">
            <li>Nombre completo del titular y correo electrónico registrado en la cuenta.</li>
            <li>Documento que acredite la identidad del titular (copia digital de identificación oficial) o, en su caso, la representación legal.</li>
            <li>Descripción clara y precisa de los datos respecto de los cuales se ejerce el derecho.</li>
            <li>Cualquier elemento o documento que facilite la localización de los datos.</li>
            <li>Domicilio, correo electrónico u otro medio para comunicar la respuesta.</li>
          </ol>
          <p>
            <strong>Plazos:</strong> VICINO responderá en un plazo máximo de <strong>20 días hábiles</strong> contados a partir de la recepción de la solicitud completa, y de proceder, hará efectiva la determinación dentro de los <strong>15 días hábiles</strong> siguientes a la respuesta, conforme al artículo 32 LFPDPPP.
          </p>
          <p>
            <strong>Adicionalmente</strong>, el Usuario puede ejecutar directamente la eliminación de su cuenta y la mayoría de sus datos desde la sección de configuración de su perfil dentro de la Plataforma.
          </p>
          <p>
            <strong>Autoridad:</strong> En caso de que el Usuario considere que su derecho a la protección de datos personales ha sido lesionado, puede acudir al <strong>INAI</strong> (www.inai.org.mx) para presentar la denuncia o queja correspondiente.
          </p>
        </section>

        {/* 10 */}
        <section>
          <h2 className="text-lg font-heading font-bold">10. Revocación del consentimiento</h2>
          <p>El Usuario puede revocar en cualquier momento el consentimiento otorgado para el tratamiento de sus datos personales, mediante el procedimiento descrito en la sección 9. La revocación no tendrá efectos retroactivos y, en ciertos casos, podrá implicar la imposibilidad de continuar utilizando la Plataforma.</p>
        </section>

        {/* 11 */}
        <section>
          <h2 className="text-lg font-heading font-bold">11. Limitación de uso o divulgación</h2>
          <p>El Usuario puede solicitar que sus datos no sean utilizados para finalidades secundarias mediante:</p>
          <ul className="list-disc pl-5 space-y-1">
            <li>Configuración de notificaciones dentro de su perfil en la Plataforma.</li>
            <li>Solicitud al correo admin@vicinomarket.com.</li>
            <li>Inscripción en el <strong>Registro Público de Consumidores (REPEP)</strong> ante la PROFECO, en lo que resulte aplicable a comunicaciones promocionales.</li>
          </ul>
        </section>

        {/* 12 */}
        <section>
          <h2 className="text-lg font-heading font-bold">12. Cookies y tecnologías similares</h2>
          <p>VICINO utiliza únicamente <strong>cookies estrictamente necesarias</strong> para:</p>
          <ul className="list-disc pl-5 space-y-1">
            <li>Mantener la sesión del Usuario activa (autenticación).</li>
            <li>Recordar preferencias de tema visual (claro/oscuro).</li>
            <li>Garantizar la integridad y seguridad de la autenticación (tokens JWT).</li>
          </ul>
          <p>VICINO <strong>no utiliza cookies publicitarias, de seguimiento entre sitios, ni rastreadores de terceros con fines de marketing</strong>. El Usuario puede configurar su navegador para bloquear cookies, lo cual puede afectar la funcionalidad de la Plataforma.</p>
        </section>

        {/* 13 */}
        <section>
          <h2 className="text-lg font-heading font-bold">13. Medidas de seguridad</h2>
          <p>Conforme al artículo 19 de la LFPDPPP, VICINO ha implementado medidas administrativas, físicas y técnicas razonables, incluyendo:</p>
          <ul className="list-disc pl-5 space-y-1">
            <li>Cifrado en tránsito mediante protocolo HTTPS/TLS 1.2 o superior.</li>
            <li>Cifrado de contraseñas mediante algoritmo bcrypt.</li>
            <li><strong>Row Level Security (RLS)</strong> a nivel de base de datos, que impide el acceso no autorizado a datos de otros Usuarios.</li>
            <li>Autenticación basada en tokens JWT con expiración limitada.</li>
            <li>Almacenamiento segregado y de acceso restringido para documentos de verificación de identidad.</li>
            <li>Registro de accesos administrativos a datos personales (logs de auditoría).</li>
            <li>Controles de acceso basados en el principio de mínimo privilegio.</li>
          </ul>
          <p>Ninguna medida de seguridad es absolutamente infalible. VICINO no garantiza la inviolabilidad total de sus sistemas, pero se compromete a mantener estándares razonables conforme al estado de la técnica.</p>
        </section>

        {/* 14 */}
        <section>
          <h2 className="text-lg font-heading font-bold">14. Vulneraciones de seguridad</h2>
          <p>En caso de ocurrir una vulneración de seguridad que afecte de forma significativa los derechos patrimoniales o morales de los titulares, VICINO informará al titular afectado, <strong>sin dilación injustificada</strong>, conforme al artículo 20 LFPDPPP. La notificación incluirá: la naturaleza del incidente, los datos comprometidos, las acciones correctivas implementadas y las recomendaciones al titular para proteger sus intereses.</p>
        </section>

        {/* 15 */}
        <section>
          <h2 className="text-lg font-heading font-bold">15. Conservación de datos</h2>
          <p>Los plazos de conservación se determinan por categoría de dato y finalidad:</p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="border-b border-border">
                  <th className="text-left py-2 pr-3 font-semibold">Categoría</th>
                  <th className="text-left py-2 font-semibold">Plazo de conservación</th>
                </tr>
              </thead>
              <tbody className="text-muted-foreground">
                <tr className="border-b border-border/50">
                  <td className="py-2 pr-3">Datos de cuenta activa</td>
                  <td className="py-2">Mientras la cuenta esté activa</td>
                </tr>
                <tr className="border-b border-border/50">
                  <td className="py-2 pr-3">Datos de cuenta tras solicitud de baja</td>
                  <td className="py-2">Hasta 30 días naturales para eliminación efectiva</td>
                </tr>
                <tr className="border-b border-border/50">
                  <td className="py-2 pr-3">Documentos de verificación (INE y selfie)</td>
                  <td className="py-2"><strong>Eliminación automática a los 90 días naturales</strong> posteriores al procesamiento</td>
                </tr>
                <tr className="border-b border-border/50">
                  <td className="py-2 pr-3">Mensajes de chat entre Usuarios</td>
                  <td className="py-2">Hasta 12 meses tras la última actividad de la cuenta</td>
                </tr>
                <tr className="border-b border-border/50">
                  <td className="py-2 pr-3">Datos de transacciones confirmadas</td>
                  <td className="py-2">Hasta 5 años, en cumplimiento del artículo 67 del Código Fiscal de la Federación</td>
                </tr>
                <tr className="border-b border-border/50">
                  <td className="py-2 pr-3">Reportes de fraude o conducta indebida</td>
                  <td className="py-2">Hasta 5 años para fines de prevención y eventual defensa legal</td>
                </tr>
                <tr className="border-b border-border/50">
                  <td className="py-2 pr-3">Datos de contacto y redes sociales publicados por el Vendedor (sección 4.6)</td>
                  <td className="py-2">Mientras el Vendedor los mantenga publicados; se eliminan al quitarlos o al desactivar el Modo Vendedor</td>
                </tr>
                <tr className="border-b border-border/50">
                  <td className="py-2 pr-3">Registro de aperturas de esos enlaces (sin identificar a quien los abre)</td>
                  <td className="py-2">90 días naturales</td>
                </tr>
                <tr>
                  <td className="py-2 pr-3">Logs técnicos y de seguridad</td>
                  <td className="py-2">Hasta 12 meses</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="mt-3">Después de los plazos señalados, los datos serán eliminados de forma segura o, en su caso, sometidos a procedimientos de <strong>disociación</strong> que impidan la identificación del titular.</p>
        </section>

        {/* 16 */}
        <section>
          <h2 className="text-lg font-heading font-bold">16. Menores de edad</h2>
          <p>La Plataforma está dirigida exclusivamente a personas mayores de <strong>18 años</strong>. VICINO no recaba ni trata, de forma consciente, datos personales de menores de edad. En caso de detectar una cuenta perteneciente a un menor, esta será suspendida y los datos eliminados conforme a lo dispuesto en la sección 15. Padres, madres o tutores que detecten que un menor ha proporcionado datos personales pueden solicitar su eliminación inmediata escribiendo a admin@vicinomarket.com.</p>
        </section>

        {/* 17 */}
        <section>
          <h2 className="text-lg font-heading font-bold">17. Contenido generado por Usuarios</h2>
          <p>El Usuario es el único responsable del contenido que publica en la Plataforma (descripciones, fotografías, mensajes, reseñas). El Usuario manifiesta que cuenta con todos los derechos necesarios sobre dicho contenido y que no infringe derechos de terceros, incluyendo derechos de propiedad intelectual o de protección de datos personales. <strong>VICINO no avala, valida ni responde por el contenido publicado por los Usuarios</strong>, y se reserva el derecho de retirar contenido que viole estas condiciones, los Términos y Condiciones de la Plataforma, o la legislación aplicable.</p>
        </section>

        {/* 18 */}
        <section>
          <h2 className="text-lg font-heading font-bold">18. Modificaciones al Aviso de Privacidad</h2>
          <p>VICINO podrá modificar el presente Aviso para adaptarlo a cambios legislativos, jurisprudenciales, de prácticas internas o nuevas funcionalidades. Las modificaciones se publicarán en la URL del Aviso dentro de la Plataforma con indicación de la fecha de la última actualización. Cuando los cambios sean <strong>sustanciales</strong>, se notificará al Usuario por correo electrónico o mediante notificación visible en la Plataforma con al menos <strong>30 días naturales</strong> de anticipación a su entrada en vigor.</p>
        </section>

        {/* 19 */}
        <section>
          <h2 className="text-lg font-heading font-bold">19. Aceptación</h2>
          <p>La utilización de la Plataforma con posterioridad a la publicación del presente Aviso de Privacidad constituye <strong>aceptación tácita</strong> de su contenido. La activación de la verificación de identidad, así como la marcación de las casillas correspondientes, constituye <strong>consentimiento expreso</strong> para el tratamiento de datos personales sensibles.</p>
        </section>

        {/* 20 */}
        <section>
          <h2 className="text-lg font-heading font-bold">20. Contacto</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="border-b border-border">
                  <th className="text-left py-2 pr-3 font-semibold">Asunto</th>
                  <th className="text-left py-2 font-semibold">Correo</th>
                </tr>
              </thead>
              <tbody className="text-muted-foreground">
                <tr>
                  <td className="py-2 pr-3">Solicitudes ARCO, revocación de consentimiento, privacidad, atención general y soporte</td>
                  <td className="py-2">admin@vicinomarket.com</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="mt-3"><strong>Domicilio:</strong> Puebla de Zaragoza, Puebla, México.</p>
          <p><strong>Autoridad de control:</strong> Instituto Nacional de Transparencia, Acceso a la Información y Protección de Datos Personales (INAI) — www.inai.org.mx — Tel. <a href="tel:8008354324" className="underline">800 835 4324</a>.</p>
        </section>

        {/* Cierre */}
        <hr className="border-border/40 my-6" />
        <p className="text-xs text-muted-foreground italic mb-2">
          <strong>Aviso para Usuarios Internacionales:</strong> Si accedes a la Plataforma desde fuera de los Estados Unidos Mexicanos (por ejemplo, desde la Unión Europea, sujeto al GDPR, o California, sujeto a CCPA), al utilizar nuestros servicios consientes expresa e inequívocamente que tus datos personales sean transferidos y tratados en México conforme a la LFPDPPP y a lo descrito en este documento.
        </p>
        <p className="text-xs text-muted-foreground italic">
          Este Aviso de Privacidad se rige e interpreta conforme a las leyes de los Estados Unidos Mexicanos. Para cualquier controversia, las partes se someten a la jurisdicción de los tribunales competentes en la ciudad de Puebla de Zaragoza, Puebla, renunciando a cualquier otro fuero que pudiera corresponderles por razón de su domicilio presente o futuro.
        </p>
      </div>
    </>
  );
}

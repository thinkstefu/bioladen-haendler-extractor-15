# bioladen*/Weiling Händler-Extractor — v3.3.1 (prioritized city centers)

- **Startreihenfolge:** Hamburg (20095), München (80331), Köln (50667), Frankfurt (60311), Stuttgart (70173).  
- **Berlin** + Umgebung (10xxx–14xxx) **ausgeschlossen**.  
- Danach Zentrums-PLZ weiterer Städte → schnelle, dichte Abdeckung mit 50 km Umland.  
- Anschließend Rest-PLZ (ohne Berlin-Bereich) für Flächendeckung.

**Technik:** GET-first + Formular-Fallback, **ohne `waitForNavigation`**, DOM/Netzwerk-Waits, DETAILS-Parsing, Dedupe, Resource-Blocking.

**Run-Input:**
```json
{ "radiusKm": 50, "delayMsBetweenZips": 30 }
```

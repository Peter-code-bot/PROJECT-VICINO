"use client";

import { publicProfileName, searchPattern } from "@vicino/shared";

import { useState, useEffect } from "react";
import { reportarError } from "@/lib/observability/reportar";
import { createClient } from "@/lib/supabase/client";
import { filtroDePersonas } from "@/lib/perfil/filtro-de-personas";

export function useSearchSuggestions(query: string) {
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  /** Faltan: que no haya ninguna no quiere decir que no haya coincidencias. */
  const [fallo, setFallo] = useState(false);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- vaciar las sugerencias cuando la consulta baja de dos caracteres
      setSuggestions([]);
      setLoading(false);
      setFallo(false);
      return;
    }

    setLoading(true);
    let isMounted = true;

    const fetchSuggestions = async () => {
      const supabase = createClient();

      // Full-text search on products_services to get matching titles
      const productsPromise = supabase
        .from("products_services")
        .select("titulo")
        .eq("estatus", "disponible")
        .regexIMatch("titulo", searchPattern(trimmed))
        .limit(4);

      // Search the visible identity: stores by their store name, people by their name or user ID.
      const usersPromise = supabase
        .from("profiles")
        .select("nombre, es_vendedor, seller_type, nombre_negocio")
        .or(filtroDePersonas(trimmed))
        .limit(2);

      const [productsRes, usersRes] = await Promise.all([productsPromise, usersPromise]);

      if (!isMounted) return;

      const error = productsRes.error ?? usersRes.error;
      if (error) reportarError(error, { tags: { action: "sugerencias_busqueda" } });
      setFallo(error !== null);

      const titles: string[] = [];

      if (productsRes.data) {
        productsRes.data.forEach((item) => titles.push(item.titulo.toLowerCase()));
      }
      if (usersRes.data) {
        usersRes.data.forEach((item) => {
          titles.push(publicProfileName(item).toLowerCase());
        });
      }

      const uniqueTitles = Array.from(new Set(titles)).slice(0, 5);
      setSuggestions(uniqueTitles);
      setLoading(false);
    };

    // Debounce the call to avoid spamming the DB while typing
    const timeoutId = setTimeout(fetchSuggestions, 300);

    return () => {
      isMounted = false;
      clearTimeout(timeoutId);
    };
  }, [query]);

  return { suggestions, loading, fallo };
}

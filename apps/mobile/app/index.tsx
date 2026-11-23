import { Redirect } from "expo-router";
import { useEffect, useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { LoadingView } from "@/components/StateViews";
import { api, ApiError, type DatabaseOption, type DemoRep, type LoginInput } from "@/lib/api";
import { useSession } from "@/lib/session";
import { colors, font, MIN_TOUCH, radius, space } from "@/lib/theme";

type Mode = "user" | "demo";

export default function LoginScreen() {
  const { session, signIn } = useSession();
  const [mode, setMode] = useState<Mode>("user");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Çok-DB kurulumunda giriş öncesi veritabanı seçimi; tek-DB'de liste boş → seçici gizli.
  const [databases, setDatabases] = useState<DatabaseOption[] | undefined>(undefined);
  const [dbId, setDbId] = useState<string | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    void api.databases().then((list) => {
      if (cancelled) return;
      setDatabases(list);
      if (list.length === 1) setDbId(list[0]?.id);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (session.status === "loading" || databases === undefined) return <LoadingView label="Oturum kontrol ediliyor…" />;

  if (session.status === "signedIn") {
    return <Redirect href={session.role === "merkez" ? "/yonetici/komuta" : "/bugun"} />;
  }

  const needsDb = databases.length > 1 && dbId === undefined;

  async function submit(input: LoginInput) {
    setBusy(true);
    setError(null);
    try {
      await signIn(dbId ? { ...input, dbId } : input);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Giriş yapılamadı.");
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={styles.safe}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Text style={styles.brand} accessibilityRole="header">
            Insider Saha
          </Text>
          <Text style={styles.lead}>Günlük rotanız ve müşterileriniz tek yerde.</Text>

          <ModeSwitch mode={mode} onChange={(m) => { setMode(m); setError(null); }} />

          {databases.length > 1 ? (
            <DatabasePicker options={databases} value={dbId} onChange={setDbId} />
          ) : null}

          {mode === "user" ? (
            <CredentialsForm busy={busy || needsDb} onSubmit={submit} />
          ) : needsDb ? (
            <Text style={styles.hint}>Önce bir veritabanı seçin.</Text>
          ) : (
            <DemoPicker busy={busy} dbId={dbId} onSubmit={submit} />
          )}

          {error ? (
            <Text style={styles.error} accessibilityRole="alert" accessibilityLiveRegion="polite">
              {error}
            </Text>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function ModeSwitch({ mode, onChange }: { mode: Mode; onChange: (m: Mode) => void }) {
  const items: { key: Mode; label: string }[] = [
    { key: "user", label: "Kullanıcı girişi" },
    { key: "demo", label: "Demo temsilci" },
  ];
  return (
    <View style={styles.switch} accessibilityRole="tablist">
      {items.map((it) => {
        const active = it.key === mode;
        return (
          <Pressable
            key={it.key}
            onPress={() => onChange(it.key)}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            style={[styles.switchItem, active && styles.switchItemActive]}
          >
            <Text style={[styles.switchText, active && styles.switchTextActive]}>{it.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

type SubmitProps = {
  busy: boolean;
  onSubmit: (input: LoginInput) => void;
};

function DatabasePicker({
  options,
  value,
  onChange,
}: {
  options: DatabaseOption[];
  value: string | undefined;
  onChange: (id: string) => void;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>Veritabanı</Text>
      <View style={styles.dbList} accessibilityRole="radiogroup">
        {options.map((o) => {
          const selected = o.id === value;
          return (
            <Pressable
              key={o.id}
              onPress={() => onChange(o.id)}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              style={[styles.dbItem, selected && styles.dbItemSelected]}
            >
              <Text style={[styles.dbText, selected && styles.dbTextSelected]}>{o.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function CredentialsForm({ busy, onSubmit }: SubmitProps) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const canSubmit = username.trim().length > 0 && password.length > 0 && !busy;

  return (
    <View style={styles.form}>
      <Field label="Kullanıcı adı">
        <TextInput
          value={username}
          onChangeText={setUsername}
          autoCapitalize="none"
          autoCorrect={false}
          textContentType="username"
          autoComplete="username"
          returnKeyType="next"
          style={styles.input}
        />
      </Field>
      <Field label="Şifre">
        <TextInput
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          textContentType="password"
          autoComplete="password"
          returnKeyType="go"
          onSubmitEditing={() => canSubmit && onSubmit({ username: username.trim(), password })}
          style={styles.input}
        />
      </Field>
      <PrimaryButton
        label={busy ? "Giriş yapılıyor…" : "Giriş yap"}
        disabled={!canSubmit}
        onPress={() => onSubmit({ username: username.trim(), password })}
      />
    </View>
  );
}

function DemoPicker({ busy, dbId, onSubmit }: SubmitProps & { dbId: string | undefined }) {
  // undefined = yükleniyor, null = sunucu listeyi vermiyor (elle kod), dizi = liste
  const [reps, setReps] = useState<DemoRep[] | null | undefined>(undefined);
  const [code, setCode] = useState("");

  useEffect(() => {
    let cancelled = false;
    setReps(undefined);
    void api.demoReps(dbId).then((r) => !cancelled && setReps(r));
    return () => {
      cancelled = true;
    };
  }, [dbId]);

  if (reps === undefined) return <LoadingView label="Temsilciler yükleniyor…" />;

  if (reps === null) {
    const n = Number(code);
    const valid = code.length > 0 && Number.isInteger(n) && n > 0;
    return (
      <View style={styles.form}>
        <Field label="Temsilci kodu">
          <TextInput
            value={code}
            onChangeText={(t) => setCode(t.replace(/\D/g, ""))}
            keyboardType="number-pad"
            style={styles.input}
          />
        </Field>
        <PrimaryButton
          label={busy ? "Giriş yapılıyor…" : "Demo olarak gir"}
          disabled={!valid || busy}
          onPress={() => onSubmit({ lngStKod: n })}
        />
      </View>
    );
  }

  return (
    <View style={styles.form}>
      <Text style={styles.label}>Bir temsilci seçin</Text>
      {reps.map((r) => (
        <Pressable
          key={r.lngStKod}
          disabled={busy}
          onPress={() => onSubmit({ lngStKod: r.lngStKod })}
          accessibilityRole="button"
          accessibilityLabel={`${r.ad}, demo olarak giriş yap`}
          style={({ pressed }) => [styles.repRow, pressed && { backgroundColor: colors.surface2 }]}
        >
          <Text style={styles.repName}>{r.ad}</Text>
          <Text style={styles.repCode}>#{r.lngStKod}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      {children}
    </View>
  );
}

function PrimaryButton(props: { label: string; disabled: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={props.onPress}
      disabled={props.disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled }}
      style={({ pressed }) => [
        styles.button,
        props.disabled && styles.buttonDisabled,
        pressed && { opacity: 0.85 },
      ]}
    >
      <Text style={styles.buttonText}>{props.label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  safe: { flex: 1, backgroundColor: colors.bg },
  content: { padding: space.xl, gap: space.lg, flexGrow: 1, justifyContent: "center" },
  brand: { fontSize: font.display, fontWeight: "800", color: colors.accent },
  lead: { fontSize: font.title, color: colors.fg2 },
  switch: {
    flexDirection: "row",
    backgroundColor: colors.surface2,
    borderRadius: radius.md,
    padding: space.xs,
  },
  switchItem: {
    flex: 1,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.sm,
  },
  switchItemActive: { backgroundColor: colors.surface },
  switchText: { fontSize: font.body, color: colors.muted, fontWeight: "600" },
  switchTextActive: { color: colors.fg },
  form: { gap: space.md },
  field: { gap: space.xs },
  label: { fontSize: font.body, fontWeight: "600", color: colors.fg2 },
  input: {
    minHeight: MIN_TOUCH,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    fontSize: font.title,
    color: colors.fg,
  },
  button: {
    minHeight: MIN_TOUCH,
    borderRadius: radius.md,
    backgroundColor: colors.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  buttonDisabled: { backgroundColor: colors.muted },
  buttonText: { color: colors.accentFg, fontSize: font.title, fontWeight: "700" },
  hint: { fontSize: font.body, color: colors.muted },
  dbList: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  dbItem: {
    minHeight: 44,
    paddingHorizontal: space.lg,
    justifyContent: "center",
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  dbItemSelected: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  dbText: { fontSize: font.body, color: colors.fg2, fontWeight: "600" },
  dbTextSelected: { color: colors.accent },
  error: { color: colors.bad, fontSize: font.body },
  repRow: {
    minHeight: MIN_TOUCH,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  repName: { fontSize: font.title, color: colors.fg, flexShrink: 1 },
  repCode: { fontSize: font.body, color: colors.muted },
});

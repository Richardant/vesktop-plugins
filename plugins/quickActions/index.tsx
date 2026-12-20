/*
 * QuickActions — acciones rápidas extra en algunos menús.
 *
 * (Por dentro: clic derecho sobre un chat privado, grupo, canal o hilo → "Guardar copia (JSON)".
 *  Descarga TODOS los mensajes de esa conversación desde el principio y los guarda en un
 *  archivo .json: autor, fecha, texto, ediciones, respuestas, menciones, reacciones, stickers,
 *  embeds y enlaces de los adjuntos.)
 */

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import definePlugin from "@utils/types";
import { saveFile } from "@utils/web";
import { ChannelStore, Constants, GuildStore, Menu, RestAPI, showToast, UserStore } from "@webpack/common";

let running: { channelId: string; cancel: boolean; } | null = null;

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function fetchPage(channelId: string, before?: string): Promise<any[]> {
    for (let attempt = 0; attempt < 6; attempt++) {
        try {
            const res = await RestAPI.get({
                url: Constants.Endpoints.MESSAGES(channelId),
                query: before ? { limit: 100, before } : { limit: 100 },
                retries: 2
            });
            return res?.body ?? [];
        } catch (e: any) {
            // Límite de velocidad de Discord: esperar lo que pida y reintentar
            const wait = (e?.body?.retry_after ?? e?.retryAfter ?? 2) * 1000;
            if (e?.status === 429 || attempt < 5) { await sleep(Math.min(wait + 250, 30_000)); continue; }
            throw e;
        }
    }
    return [];
}

function user(u: any) {
    if (!u) return null;
    return { id: u.id, username: u.username, global_name: u.global_name ?? null, bot: !!u.bot };
}

function simplify(m: any) {
    return {
        id: m.id,
        type: m.type,
        timestamp: m.timestamp,
        edited_timestamp: m.edited_timestamp ?? null,
        author: user(m.author),
        content: m.content,
        reply_to: m.message_reference?.message_id ?? null,
        mentions: (m.mentions ?? []).map(user),
        mention_everyone: !!m.mention_everyone,
        pinned: !!m.pinned,
        attachments: (m.attachments ?? []).map((a: any) => ({ filename: a.filename, url: a.url, size: a.size, content_type: a.content_type ?? null })),
        embeds: m.embeds ?? [],
        stickers: (m.sticker_items ?? []).map((s: any) => ({ id: s.id, name: s.name })),
        reactions: (m.reactions ?? []).map((r: any) => ({ emoji: r.emoji?.name ?? null, emoji_id: r.emoji?.id ?? null, count: r.count })),
        thread: m.thread ? { id: m.thread.id, name: m.thread.name } : null,
        poll: m.poll ?? null
    };
}

function channelInfo(channel: any) {
    const guild = channel.guild_id ? GuildStore.getGuild(channel.guild_id) : null;
    const recipients = (channel.recipients ?? []).map((id: string) => user(UserStore.getUser(id)) ?? { id });
    const name = channel.name || recipients.map((r: any) => r.global_name || r.username || r.id).join(", ") || channel.id;
    return { id: channel.id, type: channel.type, name, guild: guild ? { id: guild.id, name: guild.name } : null, recipients };
}

function safeName(s: string) {
    return s.replace(/[\\/:*?"<>|\n\r\t]+/g, "_").slice(0, 80) || "chat";
}

async function exportChannel(channel: any) {
    if (running) return showToast({ text: "Ya hay una copia en curso", variant: "critical" });
    running = { channelId: channel.id, cancel: false };
    const info = channelInfo(channel);
    const all: any[] = [];
    let before: string | undefined;
    showToast({ text: `Guardando copia de ${info.name}…`, variant: "default" });
    try {
        while (!running.cancel) {
            const page = await fetchPage(channel.id, before);
            if (!page.length) break;
            for (const m of page) all.push(simplify(m));
            before = page[page.length - 1].id;
            if (all.length % 1000 < 100) showToast({ text: `${all.length} mensajes…`, variant: "default" });
            if (page.length < 100) break;
            await sleep(350);
        }
        if (running.cancel) { showToast({ text: "Copia cancelada", variant: "default" }); return; }

        all.reverse(); // del más antiguo al más reciente
        const me = UserStore.getCurrentUser();
        const data = {
            exported_at: new Date().toISOString(),
            exported_by: user(me),
            channel: info,
            message_count: all.length,
            messages: all
        };
        const date = new Date().toISOString().slice(0, 10);
        const file = new File([JSON.stringify(data, null, 2)], `${safeName(info.name)} ${date}.json`, { type: "application/json" });
        saveFile(file);
        showToast({ text: `Copia lista: ${all.length} mensajes`, variant: "success" });
    } catch (e) {
        showToast({ text: "No se pudo guardar la copia: " + String((e as any)?.message ?? e), variant: "critical" });
    } finally {
        running = null;
    }
}

const patch: NavContextMenuPatchCallback = (children, props) => {
    const dmId = props?.user ? ChannelStore.getDMFromUserId(props.user.id) : undefined;
    // En el menú de un usuario se guarda el chat privado con esa persona (si existe); en los demás, el canal
    const channel = props?.user ? (dmId ? ChannelStore.getChannel(dmId) : null) : props?.channel;
    if (!channel?.id) return;
    const busyHere = running?.channelId === channel.id;
    children.push(
        <Menu.MenuGroup>
            {busyHere
                ? <Menu.MenuItem id="vc-qa-cancel" label="Cancelar copia" action={() => { if (running) running.cancel = true; }} />
                : <Menu.MenuItem id="vc-qa-save" label="Guardar copia (JSON)" action={() => void exportChannel(channel)} />}
        </Menu.MenuGroup>
    );
};

export default definePlugin({
    name: "QuickActions",
    description: "Acciones rápidas extra en algunos menús.",
    authors: [{ name: "Richardant", id: 0n }],

    contextMenus: {
        "channel-context": patch,
        "thread-context": patch,
        "gdm-context": patch,
        "user-context": patch
    }
});

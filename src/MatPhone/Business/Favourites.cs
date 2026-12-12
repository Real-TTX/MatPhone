using System.ComponentModel.DataAnnotations;
using MatPhone.Core.Telephony;
using MatPhone.Data;
using MatPhone.Data.Entities;
using MatPhone.Localization;
using MatPhone.Services;
using Microsoft.EntityFrameworkCore;

namespace MatPhone.Business;

public sealed class FavouriteInput
{
    public FavouriteKind Kind { get; set; } = FavouriteKind.User;

    [StringLength(40, ErrorMessage = "Common.Validation.TooLong")]
    public string? Label { get; set; }

    [StringLength(40, ErrorMessage = "Common.Validation.TooLong")]
    public string? Category { get; set; }

    public long? TargetUserId { get; set; }

    public long? TargetGroupId { get; set; }

    [StringLength(40, ErrorMessage = "Common.Validation.TooLong")]
    public string? Number { get; set; }
}

/// <summary>
/// A favourite as the top bar and the phone page show it: the name (the label, else the name of the colleague or the group, else the number), the category,
/// and what a click calls. <see cref="Default"/>: one of the favourites of the administration (the person has no own list).
/// </summary>
public sealed record FavouriteView(long Id, FavouriteKind Kind, string Label, string? Category, long? TargetUserId, long? TargetGroupId, string? Number, bool Default);

/// <summary>
/// The favourites of the web client ("Favoriten", like the favourites widget of a UCC client): colleagues, groups and numbers in categories. The administration
/// gives a list to everybody who has not made an own one; the first change a person makes starts the own list from it, and "back to the defaults" ends it.
/// Function keys stay what the desk phones show.
/// </summary>
public static class Favourites
{
    public const int Max = 60;

    /// <summary>
    /// The favourites a person sees: the own ones, or (without an own list) those of the administration. A favourite whose colleague or group is gone is left
    /// out, and so is the person themself.
    /// </summary>
    public static async Task<List<FavouriteView>> ListAsync(MpDbContext db, Actor actor, long userId, CancellationToken ct = default)
    {
        actor.RequireSelfOrAdmin(userId);
        var own = await db.User.Where(u => u.Id == userId).Select(u => u.OwnFavourites).FirstOrDefaultAsync(ct);
        var list = await ViewsAsync(db, own ? userId : null, ct);
        return [.. list.Where(f => f.TargetUserId != userId).Select(f => f with { Default = !own })];
    }

    /// <summary>Whether the person keeps an own list (else the defaults are shown).</summary>
    public static async Task<bool> HasOwnAsync(MpDbContext db, Actor actor, long userId, CancellationToken ct = default)
    {
        actor.RequireSelfOrAdmin(userId);
        return await db.User.Where(u => u.Id == userId).Select(u => u.OwnFavourites).FirstOrDefaultAsync(ct);
    }

    /// <summary>The rows of the editor: the own list of a person (or, without one, the defaults as a start); <paramref name="userId"/> null: the defaults.</summary>
    public static async Task<List<FavouriteInput>> EditableAsync(MpDbContext db, Actor actor, long? userId, CancellationToken ct = default)
    {
        Require(actor, userId);
        var owner = userId;
        if (userId is { } id && !await db.User.Where(u => u.Id == id).Select(u => u.OwnFavourites).FirstOrDefaultAsync(ct))
        {
            owner = null;
        }

        return await db.Favourite.AsNoTracking().Where(f => f.UserId == owner).OrderBy(f => f.Position).Select(f => new FavouriteInput
        {
            Kind = f.Kind,
            Label = f.Label,
            Category = f.Category,
            TargetUserId = f.TargetUserId,
            TargetGroupId = f.TargetGroupId,
            Number = f.Number,
        }).ToListAsync(ct);
    }

    /// <summary>The categories used so far (own and defaults), for the suggestions of the editor.</summary>
    public static async Task<List<string>> CategoriesAsync(MpDbContext db, Actor actor, long? userId, CancellationToken ct = default)
    {
        Require(actor, userId);
        return await db.Favourite.AsNoTracking().Where(f => f.Category != null && (f.UserId == null || f.UserId == userId))
            .Select(f => f.Category!).Distinct().OrderBy(c => c).ToListAsync(ct);
    }

    /// <summary>Saves the whole list in its order: the own list of a person (from then on it is theirs), or with <paramref name="userId"/> null the defaults.</summary>
    public static async Task<SaveResult> SaveAsync(MpDbContext db, Actor actor, long? userId, List<FavouriteInput> input, ActivityLogger? log = null, CancellationToken ct = default)
    {
        Require(actor, userId);
        var result = await CheckAsync(db, input, ct);
        if (!result.Ok)
        {
            return result;
        }

        await ReplaceAsync(db, userId, Build(input), ct);
        if (userId is null && log is not null)
        {
            await log.LogAsync(Text.T("Favourites.Log.Defaults"), nameof(Favourite), 0, Text.T("Favourites.Defaults"));
        }

        return SaveResult.Saved(userId ?? 0);
    }

    /// <summary>
    /// Adds one favourite at the end (the star of a colleague, a group, a number): starts the own list from the defaults first. A favourite already there is not
    /// added twice. Returns false when the target does not exist or the list is full.
    /// </summary>
    public static async Task<bool> AddAsync(MpDbContext db, Actor actor, long userId, FavouriteInput favourite, CancellationToken ct = default)
    {
        actor.RequireSelfOrAdmin(userId);
        if (!(await CheckAsync(db, [favourite], ct)).Ok)
        {
            return false;
        }

        var list = await EditableAsync(db, actor, userId, ct);
        var item = Build([favourite]).Single();
        if (list.Any(f => Same(f, item)))
        {
            await ReplaceAsync(db, userId, Build(list), ct);
            return true;
        }

        if (list.Count >= Max)
        {
            return false;
        }

        list.Add(favourite);
        await ReplaceAsync(db, userId, Build(list), ct);
        return true;
    }

    /// <summary>Removes a favourite (by what it calls); starts the own list from the defaults first.</summary>
    public static async Task RemoveAsync(MpDbContext db, Actor actor, long userId, FavouriteInput favourite, CancellationToken ct = default)
    {
        actor.RequireSelfOrAdmin(userId);
        var item = Build([favourite]).Single();
        var list = await EditableAsync(db, actor, userId, ct);
        list.RemoveAll(f => Same(f, item));
        await ReplaceAsync(db, userId, Build(list), ct);
    }

    /// <summary>Ends the own list: the person sees the favourites of the administration again.</summary>
    public static async Task ResetAsync(MpDbContext db, Actor actor, long userId, CancellationToken ct = default)
    {
        actor.RequireSelfOrAdmin(userId);
        await db.Favourite.Where(f => f.UserId == userId).ExecuteDeleteAsync(ct);
        await db.User.Where(u => u.Id == userId).ExecuteUpdateAsync(s => s.SetProperty(u => u.OwnFavourites, false), ct);
    }

    /// <summary>How many people keep an own list (shown on the page of the defaults).</summary>
    public static async Task<int> OwnListsAsync(MpDbContext db, Actor actor, CancellationToken ct = default)
    {
        actor.RequireAdmin();
        return await db.User.CountAsync(u => u.OwnFavourites, ct);
    }

    private static void Require(Actor actor, long? userId)
    {
        if (userId is { } id)
        {
            actor.RequireSelfOrAdmin(id);
        }
        else
        {
            actor.RequireAdmin();
        }
    }

    private static bool Same(FavouriteInput a, Favourite b) => a.Kind == b.Kind && b.Kind switch
    {
        FavouriteKind.User => a.TargetUserId == b.TargetUserId,
        FavouriteKind.Group => a.TargetGroupId == b.TargetGroupId,
        _ => NumberRules.Clean(a.Number) == b.Number,
    };

    private static async Task<List<FavouriteView>> ViewsAsync(MpDbContext db, long? owner, CancellationToken ct)
    {
        var rows = await db.Favourite.AsNoTracking().Where(f => f.UserId == owner).OrderBy(f => f.Position)
            .Select(f => new
            {
                f.Id, f.Kind, f.Label, f.Category, f.TargetUserId, f.TargetGroupId, f.Number,
                UserName = f.TargetUser != null && f.TargetUser.IsActive ? f.TargetUser.DisplayName : null,
                GroupName = f.TargetGroup != null ? f.TargetGroup.Name : null,
            })
            .ToListAsync(ct);
        return [.. rows
            .Where(f => f.Kind switch { FavouriteKind.User => f.UserName is not null, FavouriteKind.Group => f.GroupName is not null, _ => f.Number is not null })
            .Select(f => new FavouriteView(f.Id, f.Kind, !string.IsNullOrWhiteSpace(f.Label) ? f.Label : f.UserName ?? f.GroupName ?? f.Number ?? "",
                f.Category, f.TargetUserId, f.TargetGroupId, f.Number, false))];
    }

    private static async Task ReplaceAsync(MpDbContext db, long? userId, List<Favourite> items, CancellationToken ct)
    {
        await db.Favourite.Where(f => f.UserId == userId).ExecuteDeleteAsync(ct);
        foreach (var item in items)
        {
            item.UserId = userId;
            db.Favourite.Add(item);
        }

        await db.SaveChangesAsync(ct);
        if (userId is { } id)
        {
            await db.User.Where(u => u.Id == id).ExecuteUpdateAsync(s => s.SetProperty(u => u.OwnFavourites, true), ct);
        }
    }

    private static async Task<SaveResult> CheckAsync(MpDbContext db, List<FavouriteInput> list, CancellationToken ct)
    {
        var result = new SaveResult();
        if (list.Count > Max)
        {
            return result.Add("", Text.T("Favourites.TooMany", Max));
        }

        var users = list.Where(f => f.TargetUserId is not null).Select(f => f.TargetUserId!.Value).Distinct().ToList();
        var knownUsers = await db.User.Where(u => users.Contains(u.Id)).Select(u => u.Id).ToListAsync(ct);
        var groups = list.Where(f => f.TargetGroupId is not null).Select(f => f.TargetGroupId!.Value).Distinct().ToList();
        var knownGroups = await db.CallGroup.Where(g => groups.Contains(g.Id)).Select(g => g.Id).ToListAsync(ct);
        for (var i = 0; i < list.Count; i++)
        {
            var f = list[i];
            var field = $"Favourites[{i}]";
            switch (f.Kind)
            {
                case FavouriteKind.User when f.TargetUserId is not { } u || !knownUsers.Contains(u):
                    result.Add(field + ".TargetUserId", Text.T("Favourites.User.Required"));
                    break;
                case FavouriteKind.Group when f.TargetGroupId is not { } g || !knownGroups.Contains(g):
                    result.Add(field + ".TargetGroupId", Text.T("Favourites.Group.Required"));
                    break;
                case FavouriteKind.Number when NumberRules.Clean(f.Number).Length == 0:
                    result.Add(field + ".Number", Text.T("Favourites.Number.Required"));
                    break;
            }
        }

        return result;
    }

    private static List<Favourite> Build(IEnumerable<FavouriteInput> list)
        => [.. list.Select((f, i) => new Favourite
        {
            Position = i,
            Kind = f.Kind,
            Label = string.IsNullOrWhiteSpace(f.Label) ? null : f.Label.Trim(),
            Category = string.IsNullOrWhiteSpace(f.Category) ? null : f.Category.Trim(),
            TargetUserId = f.Kind == FavouriteKind.User ? f.TargetUserId : null,
            TargetGroupId = f.Kind == FavouriteKind.Group ? f.TargetGroupId : null,
            Number = f.Kind == FavouriteKind.Number ? NumberRules.Clean(f.Number) : null,
        })];
}

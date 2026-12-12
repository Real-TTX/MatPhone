using System.Net;
using System.Text.Json;
using MatPhone.Business;
using MatPhone.Data;
using MatPhone.Data.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace MatPhone.Tests.Integration;

/// <summary>
/// The favourites: those of the administration until a person makes an own list, the star that starts the own list from them, back to the defaults, who may
/// change what, and the top bar (/api/phone) that shows them.
/// </summary>
[Collection(IntegrationCollection.Name)]
public sealed class FavouritesTests : IClassFixture<AppFixture>
{
    private readonly AppFixture _app;

    public FavouritesTests(AppFixture app) => _app = app;

    private static Actor As(User u) => new(u.Id, u.DisplayName, u.Role == UserRole.Admin);

    private Task<T> DbAsync<T>(Func<MpDbContext, Task<T>> action) => _app.WithScopeAsync(sp => action(sp.GetRequiredService<MpDbContext>()));

    private async Task<(User Admin, User Anna, User Ben, User Cleo, long Group)> PeopleAsync(string tag)
    {
        await _app.EnsureAdminAsync();
        var admin = await DbAsync(db => db.User.FirstAsync(u => u.Email == "admin@example.com"));
        var anna = await _app.CreateUserAsync($"anna-{tag}@example.com", "Start12345", UserRole.User);
        var ben = await _app.CreateUserAsync($"ben-{tag}@example.com", "Start12345", UserRole.User);
        var cleo = await _app.CreateUserAsync($"cleo-{tag}@example.com", "Start12345", UserRole.User);
        var group = await DbAsync(async db =>
        {
            var g = new CallGroup { Name = "Zentrale " + tag };
            db.CallGroup.Add(g);
            await db.SaveChangesAsync();
            return g.Id;
        });
        return (admin, anna, ben, cleo, group);
    }

    [DatabaseFact]
    public async Task The_defaults_show_until_a_person_changes_them_and_come_back_with_reset()
    {
        var (admin, anna, ben, cleo, group) = await PeopleAsync("defaults");
        var saved = await DbAsync(db => Favourites.SaveAsync(db, As(admin), null,
        [
            new FavouriteInput { Kind = FavouriteKind.User, TargetUserId = ben.Id, Category = "Team" },
            new FavouriteInput { Kind = FavouriteKind.Group, TargetGroupId = group, Category = "Team" },
            new FavouriteInput { Kind = FavouriteKind.Number, Number = "+49 30 123-456", Label = "Pförtner" },
            new FavouriteInput { Kind = FavouriteKind.User, TargetUserId = anna.Id },
        ]));
        Assert.True(saved.Ok);

        // Anna sees the defaults, without herself; the number is cleaned, the label wins over the number
        var list = await DbAsync(db => Favourites.ListAsync(db, As(anna), anna.Id));
        Assert.Equal(3, list.Count);
        Assert.All(list, f => Assert.True(f.Default));
        Assert.Equal(ben.DisplayName, list[0].Label);
        Assert.Equal("Team", list[1].Category);
        Assert.Equal(("Pförtner", "+4930123456"), (list[2].Label, list[2].Number));
        Assert.False(await DbAsync(db => Favourites.HasOwnAsync(db, As(anna), anna.Id)));

        // the star starts her own list from the defaults; a second star on the same colleague adds nothing
        Assert.True(await DbAsync(db => Favourites.AddAsync(db, As(anna), anna.Id, new FavouriteInput { Kind = FavouriteKind.User, TargetUserId = cleo.Id })));
        Assert.True(await DbAsync(db => Favourites.AddAsync(db, As(anna), anna.Id, new FavouriteInput { Kind = FavouriteKind.User, TargetUserId = cleo.Id })));
        list = await DbAsync(db => Favourites.ListAsync(db, As(anna), anna.Id));
        Assert.Equal([ben.Id, null, null, cleo.Id], list.Select(f => f.TargetUserId));
        Assert.All(list, f => Assert.False(f.Default));

        // the administration changes the defaults: Anna keeps her own list, Ben (without one) sees the change
        await DbAsync(db => Favourites.SaveAsync(db, As(admin), null, [new FavouriteInput { Kind = FavouriteKind.User, TargetUserId = cleo.Id }]));
        Assert.Equal(4, (await DbAsync(db => Favourites.ListAsync(db, As(anna), anna.Id))).Count);
        Assert.Equal([cleo.Id], (await DbAsync(db => Favourites.ListAsync(db, As(ben), ben.Id))).Select(f => f.TargetUserId));
        Assert.True(await DbAsync(db => Favourites.HasOwnAsync(db, As(admin), anna.Id)));
        Assert.False(await DbAsync(db => Favourites.HasOwnAsync(db, As(admin), ben.Id)));
        Assert.True(await DbAsync(db => Favourites.OwnListsAsync(db, As(admin))) >= 1);

        // removing one, then back to the defaults
        await DbAsync(async db => { await Favourites.RemoveAsync(db, As(anna), anna.Id, new FavouriteInput { Kind = FavouriteKind.Number, Number = "+4930123456" }); return 0; });
        Assert.Equal(3, (await DbAsync(db => Favourites.ListAsync(db, As(anna), anna.Id))).Count);
        await DbAsync(async db => { await Favourites.ResetAsync(db, As(anna), anna.Id); return 0; });
        list = await DbAsync(db => Favourites.ListAsync(db, As(anna), anna.Id));
        Assert.Equal([cleo.Id], list.Select(f => f.TargetUserId));
        Assert.True(list[0].Default);
    }

    [DatabaseFact]
    public async Task Only_the_administration_sets_the_defaults_and_a_person_only_their_own_list()
    {
        var (_, anna, ben, _, _) = await PeopleAsync("rights");
        var fav = new FavouriteInput { Kind = FavouriteKind.User, TargetUserId = ben.Id };
        await Assert.ThrowsAsync<AccessDeniedException>(() => DbAsync(db => Favourites.SaveAsync(db, As(anna), null, [fav])));
        await Assert.ThrowsAsync<AccessDeniedException>(() => DbAsync(db => Favourites.SaveAsync(db, As(anna), ben.Id, [fav])));
        await Assert.ThrowsAsync<AccessDeniedException>(() => DbAsync(db => Favourites.ListAsync(db, As(anna), ben.Id)));

        // a favourite without its colleague, group or number is an error of its row
        var result = await DbAsync(db => Favourites.SaveAsync(db, As(anna), anna.Id,
            [fav, new FavouriteInput { Kind = FavouriteKind.Group }, new FavouriteInput { Kind = FavouriteKind.Number, Number = " - " }]));
        Assert.Equal(["Favourites[1].TargetGroupId", "Favourites[2].Number"], result.Errors.Keys.Order());

        // a colleague who leaves is no longer shown
        Assert.True((await DbAsync(db => Favourites.SaveAsync(db, As(anna), anna.Id, [fav]))).Ok);
        await DbAsync(db => db.User.Where(u => u.Id == ben.Id).ExecuteUpdateAsync(s => s.SetProperty(u => u.IsActive, false)));
        Assert.Empty(await DbAsync(db => Favourites.ListAsync(db, As(anna), anna.Id)));
    }

    [DatabaseFact]
    public async Task The_star_of_the_top_bar_and_the_editor_change_what_the_phone_shows()
    {
        var (_, anna, ben, cleo, _) = await PeopleAsync("api");
        using var client = _app.NewClient();
        await AppFixture.LoginAsync(client, anna.Email, "Start12345");

        // the star posts with the token of the page (header RequestVerificationToken)
        var html = await client.GetStringAsync("/Phone");
        var token = System.Text.RegularExpressions.Regex.Match(html, "name=\"mp-csrf\" content=\"([^\"]+)\"").Groups[1].Value;
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/phone/favourites")
        {
            Content = new FormUrlEncodedContent(new Dictionary<string, string> { ["kind"] = "User", ["id"] = ben.Id.ToString(System.Globalization.CultureInfo.InvariantCulture) }),
        };
        request.Headers.Add("RequestVerificationToken", System.Net.WebUtility.HtmlDecode(token));
        var response = await client.SendAsync(request);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        using var phone = JsonDocument.Parse(await client.GetStringAsync("/api/phone"));
        var favs = phone.RootElement.GetProperty("favourites").EnumerateArray().ToList();
        Assert.Single(favs);
        Assert.Equal(("User", ben.Id), (favs[0].GetProperty("kind").GetString(), favs[0].GetProperty("id").GetInt64()));

        // without the token the star is refused
        var refused = await client.PostAsync("/api/phone/favourites", new FormUrlEncodedContent(new Dictionary<string, string> { ["kind"] = "User", ["id"] = "1" }));
        Assert.NotEqual(HttpStatusCode.OK, refused.StatusCode);

        // the editor of "Meine Telefonie" saves the whole list in its order, with categories
        var saved = await AppFixture.PostFormAsync(client, "/Account/Telephony?tab=favourites", new Dictionary<string, string>
        {
            ["Favourites[0].Kind"] = "User",
            ["Favourites[0].TargetUserId"] = cleo.Id.ToString(System.Globalization.CultureInfo.InvariantCulture),
            ["Favourites[0].Category"] = "Kunden",
            ["Favourites[1].Kind"] = "Number",
            ["Favourites[1].Number"] = "0301234",
            ["Favourites[1].Label"] = "Tür",
        }, "/Account/Telephony?handler=Favourites");
        Assert.Equal(HttpStatusCode.Redirect, saved.StatusCode);
        var list = await DbAsync(db => Favourites.ListAsync(db, As(anna), anna.Id));
        Assert.Equal([(FavouriteKind.User, "Kunden"), (FavouriteKind.Number, null)], list.Select(f => (f.Kind, f.Category)));

        // the directory shows the star on, and its form takes the colleague away
        Assert.Contains("mp-star is-on", await client.GetStringAsync("/Directory"));
        var star = await AppFixture.PostFormAsync(client, "/Directory", new Dictionary<string, string>
        {
            ["colleague"] = cleo.Id.ToString(System.Globalization.CultureInfo.InvariantCulture), ["on"] = "false", ["back"] = "/Directory?q=cleo",
        }, "/Directory?handler=Star");
        Assert.Equal("/Directory", AppFixture.LocationPath(star));
        Assert.Equal([FavouriteKind.Number], (await DbAsync(db => Favourites.ListAsync(db, As(anna), anna.Id))).Select(f => f.Kind));
    }
}
